# Phase 3 – Test Report (Authentication & Google Login)

- Date: 2026-11-23
- Environment: macOS (Apple Silicon), Node 22.23, Podman 6.1 + docker-compose 5.7
- Stack: Keycloak 26.8.2, NestJS 12.5 + `jose` 6.2, expo-auth-session 58.0.19, expo-secure-store 58.0.3
- All numbers below come from one clean run (`npm ci`, then every check) after the final dependency update.

## Summary

| # | Requirement | Result | Evidence |
|---|---|---|---|
| 1 | Successful local login | ✅ | Real Keycloak: Authorization Code + **PKCE S256** through the real login form with the public mobile client (browserless, `scripts/lib/oidc-browserless.mjs`), code exchange, API call accepted. Also verified against the **containerised** API |
| 2 | Invalid credentials | ✅ | Keycloak re-renders the login form with "Geçersiz kullanıcı adı veya şifre"; no code issued. Wrong PKCE verifier → `invalid_grant` |
| 3 | Google login configuration | ✅ (wiring) / ⚠️ (real sign-in) | `npm run auth:verify-google` 8/8: real `keycloak-config` job creates the `google` IdP, login page shows Google, `kc_idp_hint=google` redirects to `accounts.google.com` with the configured client_id, broker redirect URI and scopes; fake provider removed afterwards. **A real Google sign-in was not tested – no Google credentials** (none invented) |
| 4 | Invalid JWT | ✅ | Unit (15) + HTTP: wrong issuer, wrong/missing audience, untrusted key, unknown kid, `alg=none`, HS256 confusion, tampered payload (role escalation), ID/refresh token as access token, missing `sub`/`exp`, malformed header → `401 TOKEN_INVALID`; no internals leaked |
| 5 | Expired JWT | ✅ | `401 TOKEN_EXPIRED` (clock tolerance 30 s verified both sides); mobile client refreshes once and retries |
| 6 | Logout | ✅ | Real Keycloak: back-channel logout → 204, refresh afterwards `invalid_grant`. Mobile: session ended + keystore wiped, also when offline |
| 7 | Refresh token | ✅ | Real Keycloak: new access token, refresh token **rotated**, reuse of the old one rejected. Mobile: proactive refresh 30 s before expiry, concurrent refreshes de-duplicated, rotated token persisted |
| 8 | Protected API | ✅ | Global default-deny guard; all non-public routes 401 without token; health/docs public; `infra:verify` checks 401 in-network |
| 9 | Role authorization | ✅ | CITIZEN-only report submission, reviewer/admin visibility, review decisions only REVIEWER/ADMIN – with signed test tokens **and** real Keycloak tokens; DB `role` column elevation grants nothing; role changes effective with the next token |
| 10 | Unauthorized access | ✅ | No token / malformed header / removed `X-User-Id` header / other citizen's report (404) / client-supplied `reporterId` (400/403) |
| 11 | Session restoration | ✅ | Mobile through the **real route tree**: stored refresh token → splash → signed-in Home/Profile, rotated token persisted; expired token → guest + token deleted; offline → guest, token kept |
| – | Identity mapping | ✅ | JIT provisioning by `sub`; e-mail collision → 409; legacy rows claimable only with a verified e-mail (audited); concurrent first requests → one row; deactivated users 403 |
| – | Infrastructure | ✅ | `infra:verify` **24/24** (Keycloak healthy, own non-superuser DB role, public issuer via internal URL, JWKS reachable from API, only `127.0.0.1:8180` published, API without internet, persistence) |

## Test counts (clean run)

| Suite | Result |
|---|---|
| API unit (`npm test -w @trafik-gozu/api`) | **40/40** (incl. 15 token-verifier cases) |
| API integration (`npm run test:api:integration`) | **105/105**, 0 skipped – `api` 56, `auth` 28, `auth-keycloak` (real Keycloak) 12, `database` 8, `swagger-disabled` 1 |
| API integration coverage | 92.1 % lines, 90.4 % statements, 74.2 % branches, 94.1 % functions |
| Mobile (`jest-expo`) | **73/73** (incl. 15 OIDC session, 7 auth store, 8 login screen, 2 session-restoration navigation, 4 API-client refresh/retry) |
| Typecheck (all workspaces + API tests) | exit 0 |
| expo-doctor | 20/20 |
| Mobile production bundle (iOS + Android) | ✅ |
| `infra:verify` | 24/24 |
| `auth:verify-google` | 8/8 |
| Secret scan | 187 files, 0 findings |

## End-to-end against the running containers

PKCE login (mobile client) → containerised API (JWKS over the internal network):
citizen `/me` 200 `[CITIZEN]`; no token 401; citizen create 201; citizen review 403; reviewer review 200;
admin `/me` `[CITIZEN, ADMIN]`; ID token as bearer 401 `TOKEN_INVALID`; after refresh 200; refresh after logout `invalid_grant`.
Test data removed afterwards.

## Issues found and fixed

| Issue | Fix |
|---|---|
| Realm import with own `clientScopes` suppressed Keycloak's built-in scopes (no `sub`/`email`/`aud`) | Use built-in scopes; audience mapper on the clients |
| Custom default-role composite ignored by realm import (users lacked CITIZEN) | `keycloak-config` reconciles `default-roles-trafik-gozu` ⊇ CITIZEN on every run |
| `fullScopeAllowed` deprecated in Keycloak 26.8 | Explicit realm-role scope mappings |
| "Some clients have not been logged out" (front-channel without URL) | Front-channel logout off; back-channel logout used |
| `keycloak-config` failed after Postgres restart (stale DB pool, found when re-checking on 2026-11-23) | Login retry loop (verified: 2 retries then success) |
| Keycloak test file imported the app before switching to the real issuer | Dynamic import after env setup |
| Legacy Phase 2 users (same e-mail as Keycloak test users, no `sub`) → 409 | Link only with IdP-verified e-mail, audited; unverified still 409 (tested) |
| Mobile: `makeRedirectUri` at import time broke tests | Lazy session/config creation |
| Mobile tests used Node `Buffer` (typecheck failure) | RN-safe base64url test helper |
| Expo released patch/minor updates; workspace hoisting left duplicate `expo` | `expo install --fix` + `npm dedupe`; doctor 20/20 |
| Unknown transitive package `noxcturnal` appeared | Investigated: official Expo dependency of `@expo/metro-config` (repo `expo/noxcturnal`), already present since Phase 1 – no action |

## Not verified / limitations

- **Real Google sign-in** – requires your own Google OAuth client (guide: `docs/security/authentication.md`).
- **On-device / simulator login** – no Xcode/Android SDK here; the system-browser step is mocked in mobile tests,
  while the same protocol is proven against real Keycloak by the browserless PKCE tests.
- Self-registration was checked to open the form (`prompt=create`); completing a registration end-to-end was not automated.
- Access tokens stay valid until expiry (≤ 5 min) after logout (no introspection) – by design, documented.
- Development realm settings (HTTP, test users, dev CLI client, `exp://*`, no e-mail verification) are not production-ready;
  see the production checklist.

## Reproduce

```bash
npm ci && npm run typecheck && npm test
npm run infra:up && npm run infra:verify
DEV_PORTS=1 scripts/compose.sh up -d && npm run test:api:integration
npm run auth:verify-google
scripts/compose.sh up -d --remove-orphans
npm run check:secrets
```

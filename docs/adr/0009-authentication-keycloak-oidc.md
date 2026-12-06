# ADR-0009: Authentication with Keycloak (OIDC, Authorization Code + PKCE)

- Status: Accepted
- Date: 2026-11-23
- Supersedes: [ADR-0008](0008-temporary-dev-identity-header.md)

## Context

Citizens must register and log in (e-mail/password and Google); reviewers and admins need stronger roles.
The platform is on-premise first (ADR-0003): no hosted identity service is mandatory. The mobile app is a
public client – it cannot keep a secret. The API must never trust a user id supplied by the client.

## Decision

**Identity provider:** self-hosted **Keycloak 26** in Docker Compose, realm `trafik-gozu`, own `keycloak`
database and non-superuser role in the shared PostgreSQL. Realm is imported from
`infrastructure/docker/keycloak/realm/trafik-gozu-realm.json` (secrets via `${ENV}` placeholders);
`keycloak-config` (idempotent, every `up`) reconciles the default role, test-user passwords and the optional
Google provider.

**Clients**
| Client | Type | Flows | Purpose |
|---|---|---|---|
| `trafik-gozu-mobile` | public, **no secret** | Authorization Code + **PKCE S256 required**; password grant off | Mobile app |
| `trafik-gozu-dev-cli` | public | password grant (local dev only) | Scripts/manual API testing; delete in production |

Access tokens get `aud=trafik-gozu-api` (audience mapper) and realm roles in `realm_access.roles`
(explicit scope mappings; "full scope allowed" is off).

**Roles:** realm roles `CITIZEN`, `REVIEWER`, `ADMIN`. Every account (registration, Google) gets `CITIZEN` via
the realm default role. Authorization uses **only the roles in the current token**; `users.role` is an
informational snapshot.

**Tokens:** RS256; access token 5 min; refresh tokens **rotated** (`revokeRefreshToken`, reuse 0); SSO idle
30 days / max 90 days (citizens stay logged in on their phone; tune per deployment). Brute-force protection on.

**Mobile:** `expo-auth-session` in the system browser (ASWebAuthenticationSession / Custom Tabs). Credentials
are typed on Keycloak's page, never in the app. Only the refresh token is stored (expo-secure-store,
`WHEN_UNLOCKED_THIS_DEVICE_ONLY`); access tokens stay in memory. Session restoration at start-up; refresh
30 s before expiry with single-flight de-duplication; one automatic retry on `401 TOKEN_EXPIRED`; logout =
back-channel RP-initiated logout (`POST /logout` with refresh token) + local wipe (works offline).
Registration via `prompt=create`; Google via `kc_idp_hint=google`.

**Google:** Keycloak **identity brokering** – the Google OAuth client id/secret live only in Keycloak
(server side, from `.env`). No Google SDK or secret in the app. Without credentials the provider is not
created at all.

**API:** global default-deny `AuthGuard` (`@Public()` opt-out for health/docs) using `jose`:
signature via JWKS (cached, rotation-aware), asymmetric algorithms only, exact `iss`, `aud` must contain
`trafik-gozu-api`, `exp`/`nbf` with 30 s tolerance, `typ=Bearer` (rejects ID/refresh tokens), `sub` required.
`@Roles(...)` for coarse checks; domain policies (status transitions, visibility) use token roles.
The issuer is the **public** Keycloak URL; the API fetches JWKS on the **internal** URL
(`hostname-backchannel-dynamic`), so both stay consistent.

**Identity mapping:** `users.external_subject = sub` (unique). First request provisions the user
(just-in-time). A different subject with an existing e-mail gets `409` – except legacy rows from before
Phase 3 (no subject), which can be claimed only with an IdP-**verified** e-mail (audited
`user.linked_to_identity`). Soft-deleted users are refused (`403`).

**Removed:** the `X-User-Id` dev header (ADR-0008). The API refuses to start if `AUTH_DEV_HEADER_ENABLED`
is still set.

## Why `jose` instead of `@nestjs/passport` + `passport-jwt`

For a bearer-only resource server Passport adds a strategy layer but no security; `passport-jwt` (last
release 2022) needs `jwks-rsa` for key rotation. `jose` is maintained, ESM-native, does JWKS caching and
rotation, and lets us pin algorithms and claims explicitly. The guard is ~60 lines and fully unit-tested.

## Consequences

- Keycloak is the only container with outbound internet (needed for Google) and a host port (login pages).
  Its port is bound to `127.0.0.1` by default.
- Logout ends the session (refresh tokens die immediately); an already-issued access token stays valid until
  it expires (≤ 5 min). The API does not introspect tokens per request (trade-off for latency/availability).
- Production must use `start` (not `start-dev`) with TLS, `sslRequired=all`, SMTP + `verifyEmail=true`, no
  test users, no `trafik-gozu-dev-cli`, and redirect URIs without `exp://*`.
- Keycloak's default login theme is used (Turkish locale default); branding is future work.

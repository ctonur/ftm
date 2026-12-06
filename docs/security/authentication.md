# Authentication (Keycloak · OIDC · PKCE)

Design and rationale: [ADR-0009](../adr/0009-authentication-keycloak-oidc.md).

```
 Mobile app ──(1) system browser: /auth?…&code_challenge=S256──▶ Keycloak login page (e-mail/password │ Google)
     ▲                                                                     │
     └──(2) trafikgozu://auth/callback?code=…  ◀───────────────────────────┘
     ──(3) POST /token  code + code_verifier (no secret) ──▶ Keycloak ──▶ access (5 min) + refresh (rotating)
     ──(4) Authorization: Bearer <access> ──▶ API ── verifies with JWKS (internal URL) ──▶ users (by sub)
```

## Local quick start

```bash
npm run infra:up                 # includes keycloak-db-init, keycloak, keycloak-config
open http://localhost:8180/admin # Keycloak admin (KC_BOOTSTRAP_ADMIN_* from .env), realm "trafik-gozu"
```

### Test accounts (realm `trafik-gozu`, local only)

| E-mail | Roles | Password |
|---|---|---|
| `vatandas@trafikgozu.local` | CITIZEN | `KC_TEST_CITIZEN_PASSWORD` in `.env` |
| `inceleme@trafikgozu.local` | CITIZEN, REVIEWER | `KC_TEST_REVIEWER_PASSWORD` |
| `yonetici@trafikgozu.local` | CITIZEN, ADMIN | `KC_TEST_ADMIN_PASSWORD` |

Passwords are generated locally and never committed; `keycloak-config` re-syncs them from `.env` on every `up`.
New accounts can be created with "Hesap oluştur" in the app (Keycloak registration, role CITIZEN).

### Getting a token for curl / Swagger (dev only)

```bash
set -a; . ./.env; set +a
TOKEN=$(curl -s -d grant_type=password -d client_id=trafik-gozu-dev-cli \
  -d username=vatandas@trafikgozu.local --data-urlencode "password=$KC_TEST_CITIZEN_PASSWORD" \
  http://127.0.0.1:8180/realms/trafik-gozu/protocol/openid-connect/token | node -pe 'JSON.parse(require("fs").readFileSync(0)).access_token')
DEV_PORTS=1 scripts/compose.sh up -d     # exposes the API on 127.0.0.1:8080
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8080/api/v1/me
```

In Swagger UI (`/api/docs`) use **Authorize** and paste the token. The mobile client itself cannot use the
password grant – only Authorization Code + PKCE.

## Mobile app

`apps/mobile/.env` (copy from `.env.example`):

| Variable | Default | Notes |
|---|---|---|
| `EXPO_PUBLIC_OIDC_ISSUER` | `http://localhost:8180/realms/trafik-gozu` | must equal `KC_PUBLIC_URL` + `/realms/trafik-gozu` |
| `EXPO_PUBLIC_OIDC_CLIENT_ID` | `trafik-gozu-mobile` | public client, **no secret exists** |
| `EXPO_PUBLIC_API_BASE_URL` | `http://localhost:8080` | API (needs `DEV_PORTS=1`) |

Redirect URI: `trafikgozu://auth/callback` (dev/production builds) or `exp://<host>/--/auth/callback` (Expo Go).
Both are allowed in the **development** realm (`exp://*` must be removed in production).

### Which URL works where

The token issuer is fixed to `KC_PUBLIC_URL`, so the device must reach Keycloak under exactly that URL.

| Device | Setup |
|---|---|
| iOS Simulator | works with `localhost` defaults |
| Android emulator / USB device | `adb reverse tcp:8180 tcp:8180 && adb reverse tcp:8080 tcp:8080`, keep `localhost` |
| Physical phone on Wi-Fi | set `KC_PUBLIC_URL=http://<LAN-IP>:8180`, `KC_BIND_ADDRESS=0.0.0.0` in `.env`, and the same issuer in `apps/mobile/.env`; then `npm run infra:up`. ⚠️ exposes Keycloak to your LAN – trusted networks only |

### Behaviour

- **Login:** "E-posta ile giriş yap" (Keycloak page), "Google ile devam et" (`kc_idp_hint=google`),
  "Hesap oluştur" (`prompt=create`). The app never handles passwords.
- **Session restoration:** at start-up the refresh token from the OS keystore is exchanged for a new access
  token; expired/revoked → guest, offline → guest with a retry message (token kept).
- **Refresh:** 30 s before expiry, one request for concurrent callers, rotated refresh token persisted;
  `401 TOKEN_EXPIRED` from the API triggers one refresh + retry.
- **Logout:** ends the Keycloak session (back-channel) and wipes local tokens – also when offline.
- **Errors:** cancel, network, provider error and expired session have Turkish messages
  (`AUTH_ERROR_MESSAGES`). Wrong passwords are handled on Keycloak's page.

## Google login (identity brokering)

The Google client secret stays in Keycloak. The app only sends `kc_idp_hint=google`.
**No Google credentials are included in this repository; you need your own OAuth client.**

### Google Cloud Console (local testing)

1. <https://console.cloud.google.com/> → create/select a project.
2. **APIs & Services → OAuth consent screen**: User type *External* (or *Internal* for a Workspace org),
   app name "Trafik Gözü (dev)", support e-mail; scopes `openid`, `email`, `profile`; while in *Testing*,
   add your Google account under **Test users**.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**
   - Application type: **Web application** (Keycloak is the confidential client – *not* Android/iOS)
   - Authorized redirect URI: **`http://localhost:8180/realms/trafik-gozu/broker/google/endpoint`**
     (if you changed `KC_PUBLIC_URL`, use `<KC_PUBLIC_URL>/realms/trafik-gozu/broker/google/endpoint`;
     Google allows plain `http` only for `localhost` – a LAN IP needs HTTPS or a `localhost` tunnel)
   - Authorized JavaScript origins: not needed.
4. Copy the client ID and secret into your local `.env` only:
   ```
   GOOGLE_CLIENT_ID=<…>.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=<…>
   ```
5. `npm run infra:up` – `keycloak-config` creates the `google` provider (`trustEmail=true`, sync mode IMPORT,
   default role CITIZEN). Check with `npm run auth:verify-google`.
6. In the app tap "Google ile devam et". If a local account with the same e-mail exists, Keycloak's
   *first broker login* flow asks to link the accounts after re-authentication.

Remove the values from `.env` and run `npm run infra:up` again to disable Google (the provider is deleted).

### Without Google credentials

The provider is not created and the login page shows no Google button; use the local test accounts.
`npm run auth:verify-google` still verifies the wiring with a **temporary fake client id** (redirect to
`accounts.google.com`, broker callback URL, scopes) and removes it afterwards. A real Google sign-in has
**not** been tested in this repository.

## API

| Variable | Example | Meaning |
|---|---|---|
| `AUTH_OIDC_ISSUER` | `http://localhost:8180/realms/trafik-gozu` | exact `iss` (must be `https://` in production) |
| `AUTH_OIDC_JWKS_URI` | `http://keycloak:8080/realms/trafik-gozu/protocol/openid-connect/certs` | internal key URL |
| `AUTH_OIDC_AUDIENCE` | `trafik-gozu-api` | required `aud` |
| `AUTH_CLOCK_TOLERANCE_SECONDS` | `30` | skew tolerance |

Error codes: `401 UNAUTHORIZED` (no token), `401 TOKEN_INVALID` (bad signature/issuer/audience/type/format),
`401 TOKEN_EXPIRED` (client should refresh), `403 FORBIDDEN` (role/deactivated), `409 CONFLICT` (e-mail
already linked to another login), `503 SERVICE_UNAVAILABLE` (JWKS unreachable).

## Production checklist

- [ ] Keycloak `start` (optimized build) behind TLS; `KC_PUBLIC_URL=https://…`; realm `sslRequired=all`
- [ ] SMTP configured, `verifyEmail=true`, `resetPasswordAllowed=true`
- [ ] Delete test users and the `trafik-gozu-dev-cli` client; remove `exp://*` redirect URIs
- [ ] Strong admin credentials, admin console not exposed publicly; MFA for REVIEWER/ADMIN
- [ ] Review token lifetimes (SSO idle/max) and brute-force settings for the deployment
- [ ] Google OAuth client in *Production* status with the production redirect URI
- [ ] Pin the Keycloak image by digest; back up the `keycloak` database

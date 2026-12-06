# Communication flows

State 2026-12-02. All flows below are exercised by tests (`auth-keycloak.int-spec`, `media-upload.int-spec`, `reporting.int-spec`, `npm run e2e:report`) unless marked.

## 1. Who talks to whom

| From → To | Protocol | Authentication | Network | Notes |
|---|---|---|---|---|
| App → Keycloak | HTTPS/HTTP (system browser) | user credentials / Google | edge | Authorization Code + PKCE S256, public client |
| App → API | REST/JSON | `Authorization: Bearer <access token>` | edge | rate limited per IP then per user; 100 kB body limit |
| App → Storage gateway | HTTP PUT / GET | **signed URL only** (query signature), no token | edge | method/path allow-list, body ≤ 17 MB, `Authorization` header refused |
| Gateway → MinIO | S3 over HTTP | the signature from the URL | internal | MinIO address re-resolved every 10 s |
| API → Keycloak | HTTP (JWKS) | none (public keys) | internal | issuer compared with the *public* URL, keys fetched from the internal one |
| API → PostgreSQL | SQL (`pg`) | runtime role `tg_api` | internal | pool ≤ 10, statement timeout 30 s |
| API → MinIO | S3 (minio-js) | API user (server-side ops), presign user (URL signing, offline) | internal | no root credentials |
| Keycloak → PostgreSQL | JDBC | own role | internal | separate database |
| Keycloak → Google | HTTPS | OAuth client | **egress** | only if configured |
| Prometheus → API | HTTP `/metrics` :9464 | network position (internal only) | internal | future |
| API → AI service / notification worker | – | – | – | not built |

## 2. Login (Authorization Code + PKCE)

```mermaid
sequenceDiagram
  participant A as App
  participant B as System browser
  participant K as Keycloak
  participant S as API
  A->>A: code_verifier, code_challenge = S256(verifier)
  A->>B: open /auth?client_id=trafik-gozu-mobile&code_challenge…
  B->>K: login (password or Google)
  K-->>B: redirect trafikgozu://…?code
  B-->>A: code
  A->>K: POST /token (code + code_verifier)
  K-->>A: access token (5 min), refresh token (rotating)
  A->>A: refresh token → OS keystore; access token → memory
  A->>S: GET /me (Bearer)
  S->>K: JWKS (cached) → verify signature, iss, aud, exp, typ, sub
  S-->>A: user + roles (provisioned by sub on first call)
```

## 3. Report with evidence (single and multipart)

```mermaid
sequenceDiagram
  participant A as App
  participant S as API
  participant D as PostgreSQL
  participant G as Gateway
  participant M as MinIO
  A->>S: POST /reports (Idempotency-Key, location + provenance, evidence metadata incl. SHA-256)
  S->>D: TX: report(DRAFT) + location(tg_point) + evidence(PENDING) + history + audit
  S-->>A: 201 {reportId, evidence[]}
  loop per evidence item
    A->>S: POST …/uploads
    S->>M: (multipart) initiate
    S->>D: upload reference (AUTHORIZED, expiry)
    S-->>A: presigned PUT URL(s)
    A->>G: PUT bytes (no token)  [parts for large files]
    G->>M: forward (signature checked by MinIO)
    A->>S: POST …/uploads/{id}/complete
    S->>D: claim (atomic: AUTHORIZED→VERIFYING)
    S->>M: (multipart) list parts → complete → read staged bytes → SHA-256, size, magic bytes, video headers
    S->>M: server-side copy to evidence bucket (If-Match ETag) → version id
    S->>D: TX: evidence UPLOADED (+ measured media props) · upload VERIFIED · audit
    S-->>A: 200 verified evidence   (thumbnail job runs after the response)
  end
  A->>S: POST /reports/{id}/submit
  S->>D: TX: all evidence verified? DRAFT→SUBMITTED, history, audit
  S-->>A: 200 tracking code
```

**Failure handling per hop:** network loss on the PUT → the app retries the same URL (1 s, 4 s back-off) or, for multipart, asks `GET …/uploads/{id}` which parts exist and sends only the rest; expired URL → fresh URLs for the same reference; `UPLOAD_INCOMPLETE` → missing parts are listed; verification failure → evidence marked rejected, user replaces the file, the server draft is reconciled by SHA-256 before the next try;
the whole create call is safe to repeat with the same `Idempotency-Key`; `complete` and `submit` are idempotent; a crash after the object copy but before the DB commit leaves the claim to expire (15 min) and the retry copies again (new version, same bytes).

## 4. Review and download

```mermaid
sequenceDiagram
  participant R as Reviewer
  participant S as API
  participant D as PostgreSQL
  participant G as Gateway
  participant M as MinIO
  R->>S: GET /reports/{id}  (submitted only; drafts → 404)
  R->>S: GET …/evidence/{id}/download-url
  S->>D: audit evidence.download_authorized (actor, asReviewer – never the URL)
  S-->>R: presigned GET (5 min, pinned to the verified version, attachment)
  R->>G: GET
  G->>M: forward
  M-->>R: original bytes
  R->>S: PATCH /reports/{id} {version, status}   (optimistic lock, role + transition table)
  S->>D: TX: status + history + audit → then NotificationsService (log-only seam)
```

## 5. Synchronous vs asynchronous

| Work | Mode | Durability |
|---|---|---|
| everything in sections 2–4 | synchronous request/response | transactional |
| thumbnail / media properties of photos | asynchronous, in the API process after the response | `processing_status` is the queue; sweep recovers interrupted jobs |
| notifications | after-commit log seam (Phase 7: outbox + worker) | none yet |
| retention, cleanup of old attempts | not implemented | – |
| AI analysis | not implemented | – |

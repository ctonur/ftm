# Threat model

Review date: 2026-12-02 · Method: STRIDE per element and trust boundary, plus abuse cases specific to a citizen reporting platform. Qualitative ratings (L/M/H) are the reviewer's judgement, not measurements.
Status of each mitigation is the one verified by tests/scans in this review ([security-review](security-review.md)); "open" items are listed in the review's risk list.

## 1. Assets

| Asset | Why it matters |
|---|---|
| Evidence originals (photos/videos with EXIF) and their hashes | the product; may be used in an official process; contain third-party personal data |
| Reporter identity and **location history** | safety of reporters (retaliation), KVKK/GDPR |
| Report integrity and status history, audit trail | trust in the review process; accountability |
| Reviewer/admin accounts and decisions | they decide what is forwarded |
| Availability of reporting | citizens must be able to report |
| Keycloak realm, signing keys | the root of all authorization |
| Backups | contain everything, in one file |

## 2. Actors

Citizen · **malicious citizen** (fake/mass/harassing reports, tampered media) · reviewer (honest, careless, or **malicious insider**) · administrator/operator (incl. database administrator) · external attacker (internet) · attacker on the citizen's network or device (rooted phone, malicious app) · compromised dependency/image (supply chain).

## 3. Data flow and trust boundaries

```mermaid
flowchart LR
  subgraph device["Citizen's phone (UNTRUSTED)"]
    app[Mobile app<br/>drafts, hashes, GPS, camera]
  end
  subgraph edge["Published (loopback in dev; TLS ingress in production)"]
    kc[Keycloak<br/>OIDC + events]
    gw[Storage gateway<br/>nginx, presigned-only]
    api[API<br/>NestJS]
  end
  subgraph internal["tg_internal – no internet, no host ports"]
    pg[(PostgreSQL + PostGIS<br/>owner ≠ runtime role)]
    minio[(MinIO<br/>originals · staging · derived)]
    met[/metrics :9464/]
  end
  rev[Reviewer console<br/>future] --> api
  app -- "1 PKCE login" --> kc
  app -- "2 JWT (authorize / complete / read)" --> api
  app -- "3 presigned PUT (no token)" --> gw --> minio
  api -- "JWKS" --> kc
  api -- "SQL (tg_api)" --> pg
  api -- "S3 (api user) + presign (presign user)" --> minio
  api --- met
```

Boundaries: **device ↔ everything** (nothing from the device is trusted: identity from the verified token, content verified server-side, metadata stored as a claim); **internet ↔ edge** (gateway/API/Keycloak); **edge ↔ internal** (the gateway proxies only presigned requests, the API holds the only application credentials); **runtime role ↔ owner role** in the database.

## 4. STRIDE

| # | Element | Threat | Mitigations (verified) | Residual | Class |
|---|---|---|---|---|---|
| T1 | Login | **Spoofing**: stolen password / credential stuffing | Keycloak lockout after 5 failures, password policy, events logged; no password handled by the platform | no MFA; registration open without e-mail verification (dev) | WARNING |
| T2 | API | **Spoofing**: forged/altered JWT, `alg=none`, key confusion, token for another audience | JWKS signature, algorithm allow-list, `iss`/`aud`/`exp`/`typ`/`sub` checks | – | PASS |
| T3 | API | **Spoofing/Elevation**: client supplies identity or roles | identity only from the verified token; body/query/header claims rejected; DB `role` not used for authorization | – | PASS |
| T4 | Report objects | **Information disclosure / Elevation**: IDOR across users, across reports, via evidence/upload ids | ownership + visibility on every operation, 404 for non-owners, child ids only through their own parent | – | PASS |
| T5 | Reviewer role | **Elevation**: citizen performs reviewer transitions; reviewer edits content or sees drafts | transition table, role checks, draft invisibility; tested per role | insider with a legitimate reviewer role can still view every submitted report (no need-to-know scoping, no per-case assignment) | WARNING |
| T6 | Evidence upload | **Tampering**: modified bytes, wrong hash, replaced staging object, executable renamed `.jpg` | server-side SHA-256 of stored bytes, ETag-pinned promotion, magic-byte check, size/duration checks, immutable verified metadata | well-formed hostile files (polyglots) and **no malware scan** | WARNING |
| T7 | Evidence authenticity | **Tampering/Repudiation**: fabricated or edited photo/video hashed by a modified app; edited EXIF/GPS | stated openly: the hash proves integrity since receipt only; everything device-reported is labelled a claim | **not solvable by hashing** — needs attestation/trusted capture/corroboration/reviewer judgement | WARNING |
| T8 | GPS and time | **Tampering**: mock location, emulator, clock changes, location of another place | mock flag (Android, advisory), server times authoritative, device times labelled untrusted, plausibility limits | undetectable spoofing; no EXIF-vs-reported comparison | WARNING |
| T9 | Presigned URLs | **Information disclosure / Tampering**: URL leaked or replayed | 15/5 min TTL, one object+method, presign-only identity, gateway method/path rules, no `Authorization` accepted, signatures never logged | bearer semantics within the TTL | WARNING (accepted) |
| T10 | Storage | **Tampering/Repudiation**: deletion or overwrite of originals by a compromised API or operator | API user lacks `DeleteObjectVersion`/bypass; versioning; DB immutability triggers; encrypted backups with checksums | no Object Lock yet; owner/root credentials can still destroy data; no replication | WARNING |
| T11 | Audit trail | **Repudiation / Tampering**: history rewritten | append-only by trigger and privilege; runtime role cannot disable triggers; evidence downloads audited with actor | superuser can rewrite undetectably; download *use* not logged | WARNING |
| T12 | API | **DoS**: floods, huge bodies, upload farming, slow requests | two-stage rate limit, body limit, upload-attempt cap, staging expiry, statement/lock/idle timeouts, container memory/pid limits, request timeout for uploads (20 min) | process-local counters; no WAF/L7 protection; gateway has no per-IP limit | WARNING |
| T13 | Database | **Elevation**: SQL injection or code defect → full control | parameterised queries only; runtime role cannot do DDL, delete reports/users/locations, touch audit; injection corpus tested | owner credentials in `.env` of the host | PASS (blast radius reduced) |
| T14 | Keycloak | **Elevation/Spoofing**: admin console exposure, dev realm leftovers | admin only via loopback port; events on | dev realm (HTTP, `exp://*`, dev CLI client, test users) must not reach production | WARNING |
| T15 | Backups | **Information disclosure**: backup copied off-host | AES-256/PBKDF2, no secrets inside, checksum verification | passphrase handling is organisational | WARNING |
| T16 | Images/dependencies | **Tampering (supply chain)**: vulnerable or malicious packages/images | lockfile + exact versions for new packages, `npm audit` gate with expiring exceptions, Trivy scans, SBOM | images not pinned by digest; LGPL libvips notice; accepted `minio` chain | WARNING |
| T17 | Logs/metrics | **Information disclosure**: tokens, signatures, personal data in logs or labels | redaction, no query strings, `crit` error log on the gateway, metrics labels low-cardinality (tested) | log pipeline in production is outside the repository | PASS |
| T18 | Network | **Information disclosure**: sniffing/MITM | internal network isolated; outbound traffic blocked except Keycloak | **no TLS in local setup** | WARNING (production blocker) |

## 5. Abuse cases specific to the domain

| Abuse | Description | Controls today | Gap / next step |
|---|---|---|---|
| **Harassment by reporting** | a user repeatedly reports a neighbour's car | account required, rate limits, human review | no per-target repeat detection (needs plate data from the AI/reviewer stage), no reporter reputation |
| **Fake or recycled evidence** | old photos, photos of other places, re-submitted files | incident ≤ 90 days; same file once per report | no cross-user duplicate hash lookup; EXIF-GPS/time not compared; see G4–G6 in [gps-and-time](../location/gps-and-time.md) |
| **Doxxing / retaliation** | exposure of the reporter's identity or location pattern | reporter data visible only to authorised reviewers; no reverse geocoding; no PII in push payloads (rule) | reviewer need-to-know scoping and access reviews are organisational; access audit exists for downloads only |
| **Insider browsing** | a reviewer looks at reports they have no business with | download audit trail | no assignment model, no alerting on unusual access |
| **Mass-report DoS of reviewers** | thousands of junk reports | per-user write budget (30/min), account creation protected by Keycloak | open registration without verification; no abuse scoring |
| **Exfiltration of evidence** | a compromised reviewer account downloads everything | 5-min version-pinned URLs, issuance audited, rate limit on download-url (write budget) | no volume alerting |
| **Tracking reporters via metadata** | EXIF/GPS in originals, location history | originals restricted; thumbnails stripped; no sharing path exists | any future export/sharing feature must strip or redact on derived copies ([ADR-0010](../adr/0010-reporting-workflow-evidence-preservation.md)) |
| **Automation bias** | reviewers rubber-stamp AI suggestions | AI advisory only, no automatic state change ([ADR-0005](../adr/0005-ai-advisory-human-decision.md)) | UI design in the reviewer phase |

## 6. Top residual risks for the roadmap

1. TLS and the production Keycloak/realm hardening (T1, T14, T18) — **before any non-local use**.
2. Evidence/location authenticity and abuse resistance (T7, T8, abuse cases) — product decisions with privacy cost.
3. Immutable evidence vault + encryption at rest + tamper-evident audit (T10, T11).
4. Malware scanning and the media worker (T6).
5. Reviewer need-to-know and access monitoring (T5).

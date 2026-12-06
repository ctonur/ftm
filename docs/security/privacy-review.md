# Privacy review — KVKK (Law No. 6698) and GDPR considerations

Review date: 2026-12-02. **This is an engineering review, not legal advice.** Legal basis, retention periods, roles (controller/processor), international-transfer decisions and the DPIA are decisions of the data controller with its
data-protection officer and counsel; where this document proposes values they are marked *proposal*. Companion: [security-review](security-review.md), [schema-review](../database/schema-review.md) §6, [backup-restore](../database/backup-restore.md).
Classes: **PASS** verified · **WARNING** · **FAIL** incomplete for production · **NOT VERIFIED**.

## 1. Personal-data inventory

| Data | Examples | Stored in | Why it exists | Sensitivity |
|---|---|---|---|---|
| Account identity | e-mail, full name, Keycloak id (`sub`), identity provider, role, last login | PostgreSQL `users`; Keycloak DB (also password hash, sessions, login events) | authenticate and attribute reports | personal |
| Report content | category, **free-text description** (may contain names, plates, addresses of third parties), incident time + UTC offset | `reports` | the report itself | personal, possibly third parties |
| **Precise location** | latitude/longitude, accuracy, fix time, source, mock flag, optional address | `locations` | where the violation happened | personal (and reveals the reporter's whereabouts at report time) |
| **Photos and videos** | vehicles, **licence plates**, faces and bystanders, surroundings; originals contain EXIF (device model, GPS, time, sometimes owner/serial) | MinIO originals, thumbnails (EXIF removed) | evidence | personal, possibly of third parties; faces can be biometric-capable data |
| Technical and audit | **IP address** in `audit_logs`, correlation/trace ids, upload attempts, rate-limit counters (memory), application logs, Keycloak events (IP, user, client) | PostgreSQL, container logs, Keycloak | security, accountability | personal (IP) |
| Derived (future) | AI suggestions: detected licence-plate text, vehicle class | not yet stored | reviewer assistance (advisory) | personal (plate = identifies an owner) |
| Backups and staging | everything above, encrypted | `backups/`, staging bucket | recovery | same as source |

No analytics, advertising, crash-reporting or tracking SDK is in the mobile app (all 34 dependencies checked); no reverse geocoding (coordinates are not sent to Google/Apple); AI inference is on-premise only ([ADR-0003](../adr/0003-on-premise-no-external-ai-apis.md)).

## 2. Principles check (KVKK Art. 4 / GDPR Art. 5)

| Principle | State |
|---|---|
| Lawfulness, fairness, transparency | **FAIL (launch blocker, not a Phase-7 blocker):** no privacy notice (*Aydınlatma Metni*, KVKK Art. 10) and no consent/notice screen exist; the settings screen's "location consent" and "notifications" switches are **in-memory only** (`settingsStore`, not persisted, not sent to the server). The **legal basis is undecided** (candidates: explicit consent for citizen reporting; statutory task for the authority) |
| Purpose limitation | **PASS (design):** the purpose is traffic-violation reporting and its review; AI only advises; nothing in the schema serves other purposes |
| Data minimisation | **WARNING:** `full_name` is required by the schema; the IP address is stored in every audit row; the description field is free text (the app tells users not to enter personal data). Review whether a display name and a truncated/pseudonymised IP suffice |
| Accuracy | **PASS:** drafts are editable until submission; submitted reports are immutable by design (corrections go through the review process) |
| Storage limitation | **WARNING:** retention periods are only *proposed* ([schema-review](../database/schema-review.md) §6); **no deletion jobs exist**. Implemented: staging objects 1 day, Keycloak events 30 days |
| Integrity and confidentiality | **PASS/WARNING:** see [security-review](security-review.md) — role separation, encrypted backups, access auditing; no TLS locally, no object-level encryption at rest, no tamper-evident audit |
| Accountability | **WARNING:** audit trail exists; no records-of-processing document, DPIA, or breach runbook |

## 3. Data-subject rights — current capability

There is **no self-service or API support** for data-subject requests yet. The procedures below are what an operator can do **today** with the owner role; they were **not executed** in this review (**NOT VERIFIED**) and need a legal hold/retention decision first.

| Right | Procedure today |
|---|---|
| Access / portability | operator query joined over `users`, `reports`, `locations`, `evidence` (metadata) for the subject's `users.id`; originals through presigned URLs issued by an operator; Keycloak export of the account. Audit rows about the subject: `audit_logs WHERE actor_id = …` (indexed, 0.1 ms at 600 k rows) |
| Rectification | drafts: the user edits; submitted reports: immutable — an operator/reviewer process must record a correction (no endpoint) |
| Erasure | not a single `DELETE`: (1) check open cases/legal holds; (2) delete the evidence objects (all versions) and thumbnails; (3) as the owner role with `SET LOCAL tg.allow_hard_delete = 'on'`: delete `evidence_*`, `locations` (these are **not** removed with the report — [schema-review](../database/schema-review.md) D10), blank the report's description; (4) anonymise the `users` row (e-mail → `deleted-<id>@invalid`, name, `external_subject` NULL) and delete the Keycloak user; (5) status history and audit rows stay (pseudonymised through the anonymised user); (6) backups expire by the retention schedule. **Conflict to resolve:** an Object-Lock/WORM vault ([evidence-architecture](../media/evidence-architecture.md) §5) makes step 2 impossible until retention ends — the controller must decide which prevails |
| Restriction / objection | operator flags (no field exists); decision belongs to the controller |
| Automated decisions | **none:** AI is advisory and a human decides ([ADR-0005](../adr/0005-ai-advisory-human-decision.md)); the schema has no "fined" state |

## 4. Third parties, transfers, processors

| Party | What it receives | Note |
|---|---|---|
| Google (only if the citizen chooses "Sign in with Google") | the login event, the e-mail/name Google already holds | identity brokering through Keycloak; end-to-end never exercised ([security-review](security-review.md)); transfer abroad by the user's own choice, to be covered in the notice |
| Push providers (Phase 7: FCM for Android, APNs for iOS) | a device token and a notification payload | **cross-border processors** — payloads must contain **no personal data, no plate, no location** ([phase-7-readiness](../notifications/phase-7-readiness.md)); the app must work without them |
| Hosting/operations staff | access to the database, logs, backups | covered by the role separation and audit; organisational controls outside this repository |
| Everyone else | nothing: no analytics, no external AI, no geocoder, no CDN | verified by dependency review and the isolated internal network (only Keycloak has outbound access, for Google brokering) |

## 5. DPIA

A **data-protection impact assessment is very likely required** (GDPR Art. 35 / KVKK Board guidance): large-scale processing of precise location and images that identify third parties (plates, faces), systematic observation of public space by citizens, and the planned use of AI. Recommendation: complete the DPIA **before** any pilot with real citizens; this document, the [threat-model](threat-model.md) and the retention proposal are its technical inputs.

## 6. Technical and organisational measures (cross-reference)

Role-separated database access; immutability of evidence metadata and audit trail; IDOR-tested authorization; short-lived signed URLs; evidence access auditing; encrypted, checksum-verified backups without secrets; rate limiting; separate staging; thumbnails without EXIF/GPS;
no personal data in metrics labels or logs' redacted fields; Keycloak brute-force protection and event log. **Missing:** TLS, encryption at rest, MFA for staff, tamper-evident audit, retention automation, breach runbook, staff training and access reviews (organisational).

## 7. Personal data in logs and metrics

* Application logs redact `authorization`, `cookie`, e-mail and password fields; request logs contain method and path (the path contains report/evidence ids, not names); presigned URLs are never logged (access log without query string, error log at `crit`).
* Metrics use route patterns, never ids, users, IPs or e-mails (tested: no UUID, no `sub`, no `@` in the exposition).
* Audit rows hold the IP of the caller; proposed retention 2 years; consider truncating the last octet.
* Error responses and traces carry correlation/trace ids only.

## 8. Findings

| # | Finding | Class |
|---|---|---|
| P1 | No privacy notice / consent flow; consent switches not persisted; legal basis undecided | **FAIL** (launch blocker) |
| P2 | No data-subject-request support; erasure procedure written but unexecuted; locations not removed with a report | **WARNING** / **NOT VERIFIED** |
| P3 | Retention not implemented (only staging and Keycloak events) | **WARNING** |
| P4 | WORM vs. erasure conflict must be decided before an immutable vault is built | **WARNING** |
| P5 | DPIA, record of processing, breach runbook absent | **WARNING** |
| P6 | Minimisation: full name required, IP stored in audit | **WARNING** |
| P7 | No trackers/analytics/external geocoder/external AI; location not sent to third parties; thumbnails EXIF-free | **PASS** |
| P8 | Phase-7 push channel will introduce cross-border processors; payload rules defined | **WARNING** (designed, not implemented) |

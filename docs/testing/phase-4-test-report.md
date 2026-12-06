# Phase 4 – Test Report (Traffic Violation Reporting)

- Date: 2026-11-30
- Environment: macOS (Apple Silicon), Node 22, Podman 6.1 + docker-compose 5.7
- Stack: Expo SDK 58 (expo 58.0.26, expo-camera 58.0.14, expo-image-picker 58.0.10, expo-location 58.0.23,
  expo-file-system 58.0.15), NestJS 12, Prisma 7.10.1, MinIO (Chainguard), Keycloak 26.8.2
- Numbers come from a clean run (`npm ci`, then every check). After the run, the MinIO API variables were renamed
  (see "Issues"), and every affected check (doctor, infra, integration, e2e, secrets) was run again with the
  same results.

## Required tests

| # | Requirement | Result | Where / how |
|---|---|---|---|
| 1 | Category selection | ✅ | Mobile: categories loaded from the API, only "Yanlış Park", loading, error and retry, login required, tap creates a draft and opens the editor. API: `GET /categories` returns only enabled categories; disabled or unknown codes give 400 |
| 2 | Camera access | ✅ (mocked native) | Mobile: permission granted, denied, and denied-permanently (Settings link), with fallback to the gallery |
| 3 | Gallery access | ✅ (mocked native) | Mobile: picker options keep originals (`quality:1`, `allowsEditing:false`, `Current`, `Passthrough`); denied permission; cancelled picker; unsupported types, Live Photos and paired videos rejected; remaining-slot limit |
| 4 | Photo capture | ✅ (mocked native) | `takePictureAsync({quality:1, exif:true})`; the file is copied byte-identically, hashed and added to the draft; EXIF date becomes the incident time |
| 5 | Video capture | ✅ (mocked native) | `recordAsync({maxDuration})` from the category (60 s); measured duration stored; muted when the microphone is denied; API rejects videos over the limit |
| 6 | Multiple evidence | ✅ | Mobile: several files, category maximum enforced, duplicates ignored without using a slot, remove. API: several uploads per report; category min/max (1–5) |
| 7 | Draft saving | ✅ | Every change is persisted (`draft.json` + media); "Taslağı kaydet"; drafts scoped to the user |
| 8 | Draft restoration | ✅ | Store rehydrated from a fresh instance, corrupt records skipped, missing media detected; drafts listed in My Reports |
| 9 | Report submission | ✅ | Engine: create, upload, submit, tracking code; UI shows phase and percentage progress, then the Submitted screen with the disclaimer. API: `submit` moves draft to submitted with a history row and audit entry. **Real stack:** `npm run e2e:report` 15/15 |
| 10 | Duplicate submission | ✅ | UI: rapid taps cause one submission (synchronous guard). Engine: single-flight. API: same Idempotency-Key gives the same report (200); 5 concurrent creates give 1 report; a reused key with a different payload gives 409; repeated submit leaves one transition |
| 11 | Validation errors | ✅ | Client (Turkish): no evidence, no location, description > 2000. API: bad category, MIME type, size, hash format, too many files, video too long, incident time in the future or older than 90 days; Content-Type 415, chunked upload 411, oversize 413, tampered bytes 422 (object discarded, audited) |
| 12 | Network interruption | ✅ | API: socket destroyed mid-upload gives `UPLOAD_INTERRUPTED`, nothing stored, retry succeeds. Engine: network error during create, upload or submit keeps state, and resume skips uploaded files without creating a duplicate |
| 13 | Application restart | ✅ | Engine state persisted after every step; a new process (fresh store) resumes from the saved server id. Lost local media gives `file_missing`; a server 404 resets the server id |

Also verified:
- Original evidence is preserved and EXIF is **not** stripped. The integration test and `e2e:report` read the
  object back from MinIO and compare it byte-for-byte, including the EXIF APP1 segment.
- Cancellation works for drafts only.
- Reviewers never see drafts, and only reviewers change statuses.
- Texts never imply acceptance by EGM (unit test on the wording).
- The migration preserves data (legacy rows survive with renamed statuses and categories).

## Test counts

| Suite | Result |
|---|---|
| API unit | **45/45** |
| API integration (real PostGIS `_test` DB, MinIO test bucket, Keycloak) | **139/139**, 6 suites (`reporting` is new) |
| API integration coverage | 92.2 % lines, 89.7 % statements, 77.8 % branches, 92.0 % functions |
| Mobile (`jest-expo` + RNTL) | **119/119**, 9 suites (new: drafts 17, submission engine 11, flow/screens 20) |
| Typecheck (all workspaces, including mobile and API test files) | exit 0 |
| Mobile production bundle (iOS + Android, `expo export`) | ✅ |
| expo-doctor | **19/20**: `expo` 58.1.0 is available (released 2026-11-26) and was deliberately not adopted yet |
| `infra:verify` | **33/33** (new: minio-init, bucket versioning, API user least privilege ×4, storage health, migration, categories) |
| `e2e:report` (PKCE login, API container, MinIO) | **15/15** |
| `auth:verify-google` | 8/8 |
| Secret scan | 218 files, 0 findings |

## End-to-end against the running containers (`npm run e2e:report`)

1. Real Keycloak login (Authorization Code + PKCE, mobile client) for the citizen and the reviewer.
2. Categories: only "Yanlış Park".
3. Draft created (201), replayed with the same key (200, same id).
4. EXIF JPEG and video uploaded and verified.
5. Submit (tracking `TG-2026-…`); a second submit changed nothing.
6. The object in MinIO is identical to the original and contains EXIF.
7. Reviewer: opens the report, moves it to `under_review`, then `approved_for_review`. The citizen's status change is refused with 403.
8. A second draft was cancelled (204, then 404).

The test data was then soft-deleted in the dev DB and its objects removed from MinIO. Audit rows remain because the table is append-only.

## Issues found and fixed

| Issue | Fix |
|---|---|
| Prisma's generated migration would drop `reports.category` and recast statuses (data loss) | Hand-written migration (`RENAME VALUE`, enum→varchar via `lower()`), plus a data-preservation test on a scratch DB |
| MinIO AccessDenied for streamed uploads (unknown size uses multipart) | Policy gets multipart actions; `expectedSize` passed to `putObject`; 70 MB upload verified |
| Expo typed routes broken: nested `react-dom` 19.3.1 next to `react` 19.3.0 | Root `overrides.react-dom` 19.3.0; lockfile regenerated (no direct major changes) |
| The same file picked twice in one batch was stored twice | Import one by one against a shared set of known hashes |
| Rapid double taps could start two submissions before state updated | Synchronous `useRef` guard (the engine is single-flight and the API idempotent as well) |
| API rejected `image/heif`, which the app can produce | Added to the allow-list, plus a contract test (API list = mobile list) |
| `npm run doctor` failed after `npm ci` (expo-doctor not installed) | Script runs a pinned `npx -y expo-doctor@1.21.9` |
| Secret scanner flagged `MINIO_API_ACCESS_KEY=tg-api` in `.env.example` | Renamed to `MINIO_API_USER` / `MINIO_API_PASSWORD` (consistent with `MINIO_ROOT_*`); scanner unchanged |
| Integration tests failed after recreating `minio-init` without `DEV_PORTS` | Documented: run integration tests with `DEV_PORTS=1` |

## Not verified / limitations

- **No real device or simulator** (no Xcode or Android SDK here). Camera, picker, location and upload are tested
  through module-boundary mocks. Original preservation was confirmed by reading the native sources of the
  installed Expo modules and, on the server side, by real byte-for-byte checks.
- iOS picker **re-encodes PNG** images (native behaviour). JPEG, HEIC, WebP and video are unchanged.
- Upload resume works per file, not per byte.
- No reverse geocoding (privacy decision). Only coordinates are shown.
- `processing` is not used until the analysis pipeline exists.
- No rate limiting, malware scan, magic-byte sniffing or orphan-object cleanup yet.
- Local drafts are protected only by the OS sandbox (not encrypted).

## Reproduce

```bash
npm ci && npm run typecheck && npm test && npm run doctor -w @trafik-gozu/mobile
npm run infra:up && npm run infra:verify
DEV_PORTS=1 scripts/compose.sh up -d
npm run test:api:integration && npm run e2e:report
scripts/compose.sh up -d --remove-orphans      # back to isolation
```

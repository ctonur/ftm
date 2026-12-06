# Phase 5 – Test Report (Media & Evidence Upload Service)

- Date: 2026-12-01
- Environment: macOS (Apple Silicon), Node 22, Podman 6.1 + docker-compose 5.7
- Stack: NestJS 12, Prisma 7.10.1, MinIO (Chainguard), nginx-unprivileged 1.30.4 (storage gateway), sharp 0.35.5, minio-js 8.0.7, Keycloak 26.8.2, Expo SDK 58
- All numbers below come from one clean run (`npm ci`, then every check) that started **after** the last code change. An earlier clean run in the same session
  failed (see "Issues"); everything was fixed and the whole run was repeated.

## Required tests

| # | Requirement | Result | Where / how |
|---|---|---|---|
| 1 | Photo upload | ✅ | Authorization → presigned PUT through the gateway → `complete`. Stored original is byte-identical (SHA-256) with EXIF + GPS intact, pinned to an S3 version; staging object removed; filename sanitised; audit entries; report `updatedAt` advances. PNG and a HEIC container also accepted |
| 2 | Video upload | ✅ | MP4 and MOV (`qt` brand): server measures the duration from the container (15 s → 15 s); several photos + videos in one report, then submit |
| 3 | Large file upload | ✅ | 33 MiB video: 7 presigned parts directly to MinIO, assembled and verified. End to end against the containers: 17 MiB in 2 × 16 MiB parts. **Not exercised:** a file near the 500 MB limit |
| 4 | Interrupted upload | ✅ | The connection to the presigned URL is destroyed mid-body: single PUT stores nothing and stays usable; multipart keeps parts 1–2, `complete` answers `UPLOAD_INCOMPLETE` listing parts 3–4 |
| 5 | Retry | ✅ | Same URL again (single); `GET …/uploads/{id}` returns the stored parts and fresh URLs for the missing ones; a new authorization supersedes the old (old multipart aborted, its URLs refused); expired reference → 410 and discarded. Mobile engine: resume of only the missing parts, also after an app restart |
| 6 | Invalid MIME type | ✅ | Declared `text/plain`, `image/gif`, `application/octet-stream`, `video/x-msvideo` → 400. **Content sniffing:** PNG declared as JPEG, HTML as JPEG, executable as MP4, JPEG as video → 422 `EVIDENCE_TYPE_MISMATCH`, nothing stored. Unreadable video container → `EVIDENCE_UNREADABLE` |
| 7 | File-size rejection | ✅ | Declared > 500 MB → 400; the gateway refuses bodies above its cap (413) before MinIO; more bytes than declared → 422 integrity failure; wrong multipart part size → 422 and upload discarded. Video longer than the category limit is refused even if the device declared less (95 s measured vs 30 s declared → `EVIDENCE_DURATION_EXCEEDED`) |
| 8 | Hash verification | ✅ | Same-size tampered bytes → 422 `EVIDENCE_INTEGRITY_FAILED`, audited, evidence stays pending, nothing in the evidence bucket; a correct retry succeeds. The DB CHECK refuses `UPLOADED` rows whose server hash differs |
| 9 | Duplicate upload | ✅ | Completing twice returns the same evidence (one audit row); 5 concurrent completions → one verification, the rest `UPLOAD_IN_PROGRESS`/200; re-uploading verified evidence → 409; the same file twice in a report → 400 / `DUPLICATE_EVIDENCE` |
| 10 | Unauthorized file access | ✅ | Other citizen, anonymous caller, reviewer on a draft, reviewer-only role on upload → 404/401/403. Gateway: unsigned, forged signature, signature for another object, download URL used to PUT/DELETE, listing, multipart POST, admin API, **valid API credentials sent as a header** → all refused. A presign-signed PUT to the originals bucket is refused; its GET of staging is refused |
| 11 | Signed URL expiration | ✅ | 2-second TTL (own test file): expired upload URL → 403 "expired"; a fresh URL for the same reference then works; expired multipart part URL → 403 and resume issues new URLs only for missing parts; expired download URL → 403 |

Also verified:
- No storage secret, API credential or presign secret appears in any API response or URL; URL lifetimes are ≤ 900 s (upload) / ≤ 300 s (download).
- Thumbnails (480 px JPEG) are separate objects in the derived bucket, carry no EXIF/GPS, and the original's hash is unchanged afterwards. HEIC and video get no thumbnail (marked `ready`, `thumbnailAvailable: false`).
- Downloads are pinned to the verified version, forced `attachment` with a server-chosen name (`TG-…-1.jpg`), `Cache-Control: private, no-store`, and audited (`asReviewer` flag).
- Draft evidence management (add/remove, limits, 422 on submitted reports); cancelling a draft discards stored, staged and derived objects.
- The migration adds the Phase 5 schema without touching data (drift check against `schema.prisma` is empty; Phase 4 data-preservation test still passes).

## Test counts (final run)

| Suite | Result |
|---|---|
| API unit | **71/71** (6 suites; new: file-type detection, MP4 duration parsing, filename sanitising, upload settings) |
| API integration (real PostGIS, MinIO test buckets, storage gateway, Keycloak) | **181/181**, 8 suites (new: `media-upload` 39, `signed-url-expiry` 3) |
| API integration coverage | 90.9 % lines, 87.6 % statements, 76.6 % branches, 90.1 % functions |
| Mobile (`jest-expo` + RNTL) | **135/135**, 9 suites (engine 24, screens 22, drafts 18, …) |
| Typecheck (all workspaces, mobile and API test files included) | exit 0 |
| Mobile production bundle (iOS + Android) | ✅ |
| expo-doctor | **19/20** – the only failure is `expo` 58.1.0 being available (released 2026-11-26); not adopted |
| `infra:verify` | **55/55** (was 33; new: staging/derived buckets, lifecycle rule, presign user limits, 9 gateway checks, MinIO recreated → gateway follows, no signatures in logs) |
| `e2e:report` (PKCE login → API container → gateway → MinIO) | **31/31** |
| `auth:verify-google` | 8/8 |
| Secret scan | 232 files, 0 findings |

## End-to-end against the running containers (`npm run e2e:report`)

Keycloak login for citizen and reviewer; categories; draft created (201) and replayed (200); a 1600×1200 JPEG with EXIF/GPS uploaded with one presigned PUT; a 17 MiB MP4 uploaded in two
presigned parts (server measured 21 s); a third photo through the API fallback; submit twice; all three stored objects byte-identical to the originals and EXIF intact; thumbnail
ready (480×360, no EXIF) in the derived bucket and not next to the original; reviewer downloads the original through a presigned URL while unsigned, wrong-method and listing requests
through the gateway get 403 and an anonymous call gets 401; reviewer moves the report to `approved_for_review` and a citizen's status change gets 403; a second draft with a staged but never
completed upload is cancelled and its staged bytes disappear. Test data was removed from the development database and MinIO afterwards.

## Issues found and fixed

| Issue | Fix |
|---|---|
| **Gateway answered 502 after MinIO was recreated** (found by the first clean run: 62 integration tests and the e2e failed). nginx resolved `minio` once at start and kept the old IP | `resolver` + variable in `proxy_pass` (address re-resolved every 10 s). Reproduced by recreating MinIO (IP changed, no gateway restart needed) and covered by a permanent `infra:verify` check |
| **nginx error log quoted full presigned URLs** (signature included) while the docs said query strings are not logged | Error log level `crit`; the access log never had the query. `infra:verify` greps the gateway logs for signatures (0) |
| **A file the server refused could not be removed**: once a submission started the draft was locked, so the only way out was cancelling the whole report | Evidence stays editable until the report is submitted (and nothing is uploading); the refused file is marked "Kabul edilmedi"; the engine reconciles the server draft (remove/add by SHA-256) before uploading. Description and location stay locked. Tests added; a Phase 4 test that asserted the old lock was rewritten |
| AVIF files listing `mif1` as a compatible brand were classified as HEIF | Major brand decides; generic image brands count only with an HEVC brand (found by a unit test) |
| Mobile screen tests and `e2e:report` used the old upload interface; the e2e's random bytes were (correctly) rejected as "not a video" | Tests rewired to authorize → PUT → complete; e2e rewritten with real JPEG/MP4 data |
| Gateway config could not be rendered with a tmpfs `conf.d` (Podman compose ignores `uid=`) | Own read-only `nginx.conf`; site config rendered into `/tmp` |
| A duplicate-completion test compared `processingStatus`, which changes when the thumbnail job finishes in between | Field excluded from the equality check |

## Not verified / limitations

- **No real device or simulator** (no Xcode / Android SDK here). Camera, picker and the native `File.upload` are covered by module-boundary mocks. For a phone, `STORAGE_PUBLIC_URL` must be an address the phone can reach (documented, untested).
- **File sizes:** largest real uploads were 33 MiB (integration) and 17 MiB (end to end). The 500 MB limit and the S3 limit of 10 000 parts were not exercised.
- **HEIC and MOV** were tested with synthetic containers (type detection and duration parsing), not files from real iPhones.
- **Plain HTTP** in local development: presigned URLs and media cross the network unencrypted. TLS at the gateway is required for any shared deployment.
- **Shallow content checks:** magic bytes and the container's movie-header duration; no full decode, malware scan or per-track duration check. No thumbnails for video/HEIC (no ffmpeg / HEVC decoder).
- **Abandoned data:** staging objects expire via a lifecycle rule (1 day, verified to exist). Stale multipart uploads rely on MinIO's own cleanup (documented default 24 h – *not* verified). Upload-attempt rows are kept without a retention job.
- Thumbnails are generated in the API process after the response (no queue); a restart in that moment leaves `processingStatus: processing` until a future job picks it up.
- Intermittent Jest message "A worker process has failed to exit gracefully" in the mobile run (also present in the Phase 4 run). It does not occur when suites run alone or with `--detectOpenHandles`; cause not identified, no test fails because of it.
- The mobile app copies each multipart part into a temporary file before sending it; one part (≤ 16 MiB) is in JS memory during that copy.

## Reproduce

```bash
npm ci && npm run typecheck && npm test && npm run doctor -w @trafik-gozu/mobile
npm run infra:up && npm run infra:verify
DEV_PORTS=1 scripts/compose.sh up -d
npm run test:api:integration && npm run e2e:report
scripts/compose.sh up -d --remove-orphans      # back to isolation
```

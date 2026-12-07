# @trafik-gozu/mobile

Trafik Gözü citizen app – Expo SDK 58, React Native 0.88, TypeScript, Expo Router.

## Run

```bash
npm install            # from repo root
npm run start          # Metro dev server (this folder) – or `npm run mobile` from root
# press i → iOS Simulator (needs Xcode), a → Android emulator (needs Android Studio),
# or scan the QR code with Expo Go on a device.
```

## Scripts

| Script | What |
|---|---|
| `npm run typecheck` | `tsc --noEmit` for app code and (with `tsconfig.test.json`) tests |
| `npm test` | Jest (jest-expo preset) + React Native Testing Library |
| `npm run doctor` | `expo-doctor` dependency/config checks |
| `npm run lint` | `expo lint`. The repository-wide `npm run lint` (root, ESLint flat config, **0 warnings allowed**) also covers this app and is the one CI runs |

Add dependencies with `npx expo install <pkg>` so versions match the SDK.

## Configuration

Copy `.env.example` to `.env` (git-ignored). Values are public (no secrets – the OIDC client uses PKCE).
Phones/emulators and Keycloak URLs: [docs/security/authentication.md](../../docs/security/authentication.md#mobile-app).

## Screens

| Route | Screen | Notes |
|---|---|---|
| `/` | Splash | Restores the session (secure refresh token), then `/home` (min. 1.2 s) |
| `/home` (tab) | Home | Logo, welcome, **İhlal Bildir**, My Reports, information |
| `/reports` (tab) | My Reports | Own reports from `GET /api/v1/reports` when signed in |
| `/profile` (tab) | Profile | Name, e-mail, role, provider; login / logout |
| `/settings` (tab) | Settings | Notification & location-consent toggles (in-memory) |
| `/login` (modal) | Login | Keycloak via system browser: e-mail/password, Google (`kc_idp_hint`), register (`prompt=create`) |
| `/report/categories` | Report categories | Step 1: login required; enabled categories from `GET /api/v1/categories` (initially "Yanlış Park"); creates a local draft |
| `/report/draft/[id]` | Draft editor | Evidence list (**in-app camera only**, no gallery import – ADR-013; up to the category's limit), optional description (≤ 2000), automatic GPS location (retry, settings link when denied; permission / approximate / last-known hints; **map correction** via the local tile server, Phase 6), incident time from the capture time; **Taslağı kaydet** / **Vazgeç** |
| `/report/draft/[id]/camera` | Camera | Photo (`quality: 1`, EXIF) or video (max length from category; muted if microphone denied); permission/settings UI |
| `/report/draft/[id]/review` | Review & submit | Summary, validation issues, **Onayla ve gönder**, phase + upload progress, resumable after errors/restarts, EGM disclaimer |
| `/report/submitted` | Submitted | Tracking number; states that receipt ≠ acceptance by EGM |

## Reporting internals (`src/features/report`)

| File | Role |
|---|---|
| `draftStorage.ts` | Drafts in `Paths.document/report-drafts/<id>/` (`draft.json` + byte-identical media copies, SHA-256 via `File.digest`) |
| `draftStore.ts` | Zustand store; every change persisted; drafts scoped to the logged-in user (`sub`); duplicate files ignored; on `hydrate()` legacy evidence that did not come from the camera (`source !== 'camera'`, written by older versions) is deleted from drafts that are not being submitted |
| `media.ts` | MIME allow-list and extension helpers for camera captures. **No gallery/picker code path exists** (CAPTURE-INTEGRITY ADR-013, TG-0025); the device no longer reads EXIF time (server-side only, Phase 6 decision 2) |
| `location.ts` | Foreground GPS (high accuracy, timeout → last known, reported as `fixKind`), permission status + precise/approximate, Android `mocked` flag sent as an advisory `mockProvider`; manual map points (`manualLocation`); altitude / heading / speed are never read; the timeout timer is always cleared; **no reverse geocoding** (privacy) |
| `time.ts` | Instants with the device's **UTC offset** (`isoWithOffset`, `localNowIso`, `instant`): capture offsets are kept, the incident time is the earliest capture *by instant* |
| `stallWatchdog.ts` | Aborts a transfer that reports no progress for 90 s (the engine then retries or resumes) |
| `locationPayload.ts`, `features/location/*`, `lib/clientTime.ts` | Phase 6: API location allow-list (`buildLocationInput`), permission mapping, local-only `MapProvider` + tile math, `X-Client-Time` fetch wrapper. Details: `docs/apps/mobile-user.md` (Konum ve zaman) |
| `submission.ts` | Single-flight engine (automatic retry of transient failures after 1 s and 4 s – every retried call is idempotent; location sent with provenance): create (Idempotency-Key) → reconcile server draft with the local evidence list → per file: authorize → PUT to presigned URL(s) → complete → submit; progress and upload references persisted after each step; refused files are marked for replacement |
| `submissionTransport.ts` | Real transport: `File.upload` with `BINARY_CONTENT` straight to the presigned storage URL (no Authorization header); multipart parts are copied into a temp file first |

Uploads go directly to object storage through the storage gateway: set `EXPO_PUBLIC_API_BASE_URL` to the API and make sure `STORAGE_PUBLIC_URL` on the backend is reachable from the device (on a phone: your computer's LAN address, see `.env.example`).
If the server refuses a file (wrong type, video too long, changed file), the editor marks it "Kabul edilmedi" and lets the user replace it; the next attempt cleans up the server draft.

Permissions (camera, microphone, location when-in-use; **no photo-library permission** – the `expo-image-picker` plugin was removed from `app.json`) are declared with Turkish texts in `app.json`.
Denied permissions never block the rest of the flow: the user can open Settings. Evidence can only be added with the in-app camera, so a denied camera permission blocks adding evidence until it is granted.

See [docs/architecture/overview.md](../../docs/architecture/overview.md) for structure.

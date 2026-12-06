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
| `/report/draft/[id]` | Draft editor | Evidence list (camera / gallery, up to the category's limit), optional description (≤ 2000), automatic GPS location (retry, settings link when denied), incident time from EXIF/capture; **Taslağı kaydet** / **Vazgeç** |
| `/report/draft/[id]/camera` | Camera | Photo (`quality: 1`, EXIF) or video (max length from category; muted if microphone denied); permission/settings UI |
| `/report/draft/[id]/review` | Review & submit | Summary, validation issues, **Onayla ve gönder**, phase + upload progress, resumable after errors/restarts, EGM disclaimer |
| `/report/submitted` | Submitted | Tracking number; states that receipt ≠ acceptance by EGM |

## Reporting internals (`src/features/report`)

| File | Role |
|---|---|
| `draftStorage.ts` | Drafts in `Paths.document/report-drafts/<id>/` (`draft.json` + byte-identical media copies, SHA-256 via `File.digest`) |
| `draftStore.ts` | Zustand store; every change persisted; drafts scoped to the logged-in user (`sub`); duplicate files ignored |
| `media.ts` | Gallery picker options that keep originals (`quality: 1`, `allowsEditing: false`, `Current`, `Passthrough`), MIME allow-list, EXIF date parsing |
| `location.ts` | Foreground GPS (high accuracy, timeout → last known), Android `mocked` flag sent as an advisory `mockProvider`; the timeout timer is always cleared; **no reverse geocoding** (privacy) |
| `time.ts` | Instants with the device's **UTC offset** (`isoWithOffset`, `localNowIso`, `instant`): EXIF offsets are kept, the incident time is the earliest capture *by instant* |
| `stallWatchdog.ts` | Aborts a transfer that reports no progress for 90 s (the engine then retries or resumes) |
| `submission.ts` | Single-flight engine (automatic retry of transient failures after 1 s and 4 s – every retried call is idempotent; location sent with provenance): create (Idempotency-Key) → reconcile server draft with the local evidence list → per file: authorize → PUT to presigned URL(s) → complete → submit; progress and upload references persisted after each step; refused files are marked for replacement |
| `submissionTransport.ts` | Real transport: `File.upload` with `BINARY_CONTENT` straight to the presigned storage URL (no Authorization header); multipart parts are copied into a temp file first |

Uploads go directly to object storage through the storage gateway: set `EXPO_PUBLIC_API_BASE_URL` to the API and make sure `STORAGE_PUBLIC_URL` on the backend is reachable from the device (on a phone: your computer's LAN address, see `.env.example`).
If the server refuses a file (wrong type, video too long, changed file), the editor marks it "Kabul edilmedi" and lets the user replace it; the next attempt cleans up the server draft.

Permissions (camera, microphone, photos, location when-in-use) are declared with Turkish texts in `app.json`.
Denied permissions never block the rest of the flow: the user can switch to the gallery or open Settings.

See [docs/architecture/overview.md](../../docs/architecture/overview.md) for structure.

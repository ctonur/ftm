# Phase 1 – Test Report

- Date: 2026-11-15
- Environment: macOS (Apple Silicon), Node 22.23.4, npm 10.9.9, Podman 6.1.2 (arm64 VM) + docker-compose 5.7.0
- Stack: Expo SDK 58.0.25, React Native 0.88.1, React 19.3.0, TypeScript 6.0, Jest 30.5, RNTL 14.1
- All results below come from one clean run (`rm -rf node_modules && npm ci`, then every check).

## Summary

| # | Requirement | Result | How verified |
|---|---|---|---|
| 1 | Application starts successfully | ✅ Pass (bundler level) | Metro dev server starts (`packager-status:running`) and serves iOS & Android bundles (HTTP 200); production `expo export` for iOS + Android succeeds (Hermes bytecode); `expo-doctor` 20/20 |
| 2 | Navigation works | ✅ Pass | 11 integration tests on the **real** `src/app` route tree (splash→home redirect, all tabs, push/back, modal login, 6 deep links) |
| 3 | All initial screens render | ✅ Pass | 12 screen tests – all 7 screens |
| 4 | Android layout works | ⚠️ Partial | JS-level tests with `Platform.OS = 'android'` (sections render, safe-area edges, 48dp touch target) + Android bundle builds. **Not run on an emulator** (no Android SDK on this machine) |
| 5 | iOS layout works | ⚠️ Partial | Same as above for `ios` + iOS bundle builds. **Not run on a simulator** (Xcode not installed – `simctl` unavailable) |
| 6 | No TypeScript errors | ✅ Pass | `npm run typecheck` – mobile + 3 packages, strict + `noUncheckedIndexedAccess`, exit 0 |
| 7 | Unit tests pass | ✅ Pass | **39/39 tests, 5/5 suites**, 0 console warnings; coverage 91.9% statements / 75.8% branches / 86% functions / 91.3% lines |
| 8 | Docker Compose services start | ✅ Pass | `npm run infra:verify` – 11/11 checks |
| 9 | PostgreSQL health check passes | ✅ Pass | Container `healthy` (pg_isready + PostGIS extension present); PostGIS 3.7.0 spatial query works |
| 10 | MinIO health check passes | ✅ Pass | Container `healthy` (`mc ready local`); private bucket `tg-evidence` verified by querying MinIO |
| 11 | No secrets committed | ✅ Pass | `npm run check:secrets` – 94 files, 0 findings; scanner negative-tested (planted private key and password both detected, exit 1); `.env` confirmed git-ignored |

## Mobile tests (`apps/mobile/__tests__`)

```
screens.test.tsx (12)
  ✓ SplashScreen › renders logo and tagline, then redirects to home
  ✓ HomeScreen › renders logo, welcome, primary CTA, my reports and information sections
  ✓ HomeScreen › states that AI never makes the final decision
  ✓ HomeScreen › "İhlal Bildir" opens the report categories screen
  ✓ LoginScreen (placeholder) › renders the form
  ✓ LoginScreen (placeholder) › shows Zod validation errors for empty / invalid input
  ✓ LoginScreen (placeholder) › does not fake a session: valid input shows a "not yet available" notice
  ✓ ReportCategoriesScreen › lists every violation category
  ✓ ReportCategoriesScreen › marks a category as selected
  ✓ MyReportsScreen › shows empty state and a login prompt for anonymous users
  ✓ ProfileScreen › renders guest identity and navigates to login and settings
  ✓ SettingsScreen › renders sections and toggles update the store
navigation.test.tsx (11)  – real routes via expo-router/testing-library
  ✓ starts on the splash screen and redirects to home
  ✓ renders the bottom navigation with all tabs
  ✓ switches screens via the bottom navigation
  ✓ "İhlal Bildir" pushes the categories screen and back returns home
  ✓ opens login from profile
  ✓ deep link /home, /reports, /profile, /settings, /login, /report/categories resolves (6)
platform-layout.test.tsx (6)  – ios and android
  ✓ renders all home sections
  ✓ pads the top safe area and leaves bottom to the tab bar
  ✓ primary CTA meets the minimum touch-target size
packages.test.ts (8)
  ✓ shared-types: no automatic-fine status; every category/status has a Turkish label
  ✓ validation: valid login; invalid email + short password; future incident time rejected
  ✓ api-client: URL + bearer token; no token → no header; non-2xx → ApiError
stores.test.ts (2)
  ✓ authStore signOut; settingsStore privacy-preserving default
```

## Infrastructure (`npm run infra:verify`)

```
✓ postgres + minio report healthy
✓ pg_isready
✓ extensions postgis, pgcrypto, citext installed
✓ PostGIS spatial query works (3.7.0)
✓ mc ready local
✓ evidence bucket exists with private access
✓ no host ports published
✓ tg_internal network is internal
✓ no outbound internet from containers
✓ containers were recreated            (down → up)
✓ data survived restart (named volume)
Result: 11 passed, 0 failed
```

Also verified manually: `DEV_PORTS=1` override exposes MinIO (HTTP 200 on `/minio/health/live`) and Postgres on
127.0.0.1 only; observed side effect – outbound internet becomes available while active (documented).
On this machine port 9000 was already in use by another process, so the override was tested on 19000/19001/15432
via the `.env` port variables.

## Issues found and fixed during Phase 1

| Issue | Fix |
|---|---|
| `postgis/postgis` image is amd64-only | Custom image: official multi-arch `postgres:17` + PGDG PostGIS (ADR-0004) |
| Official MinIO images no longer pullable | Chainguard MinIO image, configurable via `MINIO_IMAGE` (ADR-0004) |
| Duplicate React (19.3.0 vs 19.3.1) broke hooks in router tests | Root `overrides.react` + regenerated lockfile (ADR-0002) |
| Jest fake timers deadlock RNTL 14 async render (test hang) | Real timers + `waitFor`/`findBy*` (ADR-0006) |
| `splash` key rejected by SDK 58 config schema | Moved to `expo-splash-screen` config plugin |
| Modal `login` deep link had no screen underneath | `unstable_settings.anchor = '(tabs)'` |
| `docker` is a shell alias (not on PATH) for scripts | `scripts/compose.sh` auto-detects Docker / Podman |

## Not verified / out of scope

- **On-device / simulator runs** for iOS and Android – toolchains not installed here. Recommended next:
  `npx expo run:ios` / `run:android`, or Expo Go, plus Maestro E2E flows in CI.
- Visual regression, accessibility audit with screen readers (VoiceOver/TalkBack).
- Lint (`expo lint`) not configured yet.
- `npm audit` advisories in transitive tooling not yet triaged.

## How to reproduce

```bash
npm ci
npm run typecheck
npm test
npm run check:secrets
cp .env.example .env   # set passwords
npm run infra:verify
npm run doctor -w @trafik-gozu/mobile
```

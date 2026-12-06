# ADR-0006: Mobile stack – Expo, Expo Router, TanStack Query, Zustand

- Status: Accepted
- Date: 2026-11-14

## Context

One team must ship Android and iOS apps with camera, media, GPS and secure storage.

## Decision

- **React Native + Expo SDK 58** (RN 0.88, React 19.3), TypeScript strict, Continuous Native Generation
  (no committed `ios/`/`android/`; native config via `app.json` + config plugins).
- **Expo Router** (file-based) – routes in `src/app/` are thin re-exports of `src/screens/*`.
- **TanStack Query** for server state, **Zustand** for client state, **React Hook Form + Zod** for forms.
- **Jest (jest-expo preset) + React Native Testing Library 14**; router integration tests via
  `expo-router/testing-library` against the real `src/app` tree.
- Builds: local (`expo run:*` / `expo prebuild` + Xcode/Gradle) so no cloud build service is mandatory (ADR-0003).
  EAS remains optional.

## Consequences

- Native modules beyond Expo Go's set need a development build.
- RNTL 14's `render`/`fireEvent` are async; Jest fake timers deadlock its async render – tests use real
  timers with `waitFor`/`findBy*` instead.

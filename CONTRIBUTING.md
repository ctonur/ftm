# Contributing to Trafik Gözü

## Workflow

1. Read `README.md`, `docs/architecture/overview.md` and the relevant ADRs in `docs/adr/` first.
2. Branch from `main`: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`, `chore/<topic>`.
3. Keep changes focused. Don't rewrite working modules without a reason recorded in the PR (or an ADR).
4. Before opening a PR, all of these must pass locally:
   ```bash
   npm run typecheck
   npm test
   npm run check:secrets
   ```
5. Update docs (README, CHANGELOG, ADRs, test report) in the same PR as the code.
6. Never claim something works without a test or a documented manual verification.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/): `feat(mobile): add report categories screen`.

## Architecture decisions

Significant or hard-to-reverse decisions need an ADR: copy `docs/adr/template.md` to the next number,
set status `Proposed`, and link it from the PR. Superseded ADRs are kept and marked as such.

## Code conventions

- TypeScript `strict` everywhere. No `any` without a comment explaining why.
- Mobile: route files in `apps/mobile/src/app/` are thin; screens live in `src/screens/`, reusable UI in
  `src/components/`, state in `src/stores/` (Zustand), server state via TanStack Query.
- Use `npx expo install <pkg>` (not `npm install`) for mobile dependencies, so versions match the Expo SDK.
- User-facing strings are Turkish; code, comments and docs are English.
- Accessibility: every interactive element needs an `accessibilityRole` and label; minimum touch target 48dp.
- Tests live in `apps/mobile/__tests__/`, never inside `src/app/`.

## Hard rules

- No secrets in the repo. `.env` is git-ignored; only `.env.example` with `CHANGE_ME` placeholders.
- No external AI inference APIs (OpenAI, Anthropic, etc.) and no mandatory cloud SDKs (ADR-0003).
- AI output is advisory only; no code path may issue a fine or final decision automatically (ADR-0005).

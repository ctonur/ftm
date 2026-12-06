# Testing Strategy

| Level | Tooling | Location | Status |
|---|---|---|---|
| Unit / component | Jest (jest-expo) + React Native Testing Library 14 | `apps/mobile/__tests__/` | In place |
| Navigation integration | `expo-router/testing-library` on real `src/app` | `apps/mobile/__tests__/navigation.test.tsx` | In place |
| Shared packages | Jest (run through the mobile config) | `apps/mobile/__tests__/packages.test.ts` | In place |
| Infrastructure | `scripts/verify-infra.sh` | `npm run infra:verify` | In place |
| Secret hygiene | `scripts/check-secrets.mjs` | `npm run check:secrets` | In place |
| Mobile E2E (device/simulator) | Maestro (planned) | – | Planned |
| API unit | Jest (ESM, @swc/jest) | `services/api/src/**/*.spec.ts` | In place |
| API integration | Jest + Supertest + real PostgreSQL/PostGIS `*_test` DB | `services/api/test/*.int-spec.ts` | In place |
| Auth end-to-end | real Keycloak, browserless Authorization Code + PKCE (`scripts/lib/oidc-browserless.mjs`) | `services/api/test/auth-keycloak.int-spec.ts` | In place |
| Reporting flow (mobile) | Jest + RNTL with in-memory mocks of expo-file-system / camera / image-picker / location (`jest.setup.ts`) | `apps/mobile/__tests__/report-*.test.ts(x)` | In place |
| Reporting API + storage | Supertest + real MinIO test bucket (`<bucket>-test`) | `services/api/test/reporting.int-spec.ts` | In place |
| Media upload service | Supertest + real MinIO (3 test buckets) + real storage gateway; presigned PUTs sent with `fetch` like a device | `services/api/test/media-upload.int-spec.ts`, `signed-url-expiry.int-spec.ts` | In place |
| Media inspection (pure logic) | Jest unit | `services/api/src/modules/evidence/media-inspection.spec.ts` | In place |
| Reporting + media end-to-end (running stack) | Keycloak PKCE → API container → storage gateway → MinIO byte comparison | `npm run e2e:report` | In place |
| Google IdP wiring | real `keycloak-config` job with a temporary fake client | `npm run auth:verify-google` | In place |
| Database hardening | real PostGIS as the **runtime role** `tg_api`: privileges, append-only audit, immutable evidence, `tg_point`, UUIDv7, constraints | `services/api/test/database-hardening.int-spec.ts`, `database.int-spec.ts` | In place |
| Security (OWASP API Top 10) | IDOR matrix over all object operations, mass assignment, role boundaries, injection corpus, headers/CORS/error bodies | `services/api/test/security.int-spec.ts` | In place |
| Rate limiting, observability | real limits over HTTP; metrics exposition (no ids/PII in labels), trace headers | `rate-limit.int-spec.ts`, `observability.int-spec.ts`, `src/modules/common/**/*.spec.ts` | In place |
| Location and time, evidence metadata | UTC + original offset, provenance, device vs server times; measured video resolution/FPS | `location-time.int-spec.ts`, `evidence-metadata.int-spec.ts`, `src/modules/common/time.spec.ts` | In place |
| Architecture rules | allowed module-dependency matrix | `services/api/src/architecture.spec.ts` | In place |
| Documentation consistency | OpenAPI snapshot equals the generated document; API inventory fresh | `docs-consistency.int-spec.ts`, `npm run docs:check` | In place |
| Infrastructure (extended) | 70 checks: roles/privileges/triggers, limits and capabilities, metrics, gateway incl. MinIO recreation and log hygiene, isolation, persistence | `npm run infra:verify` | In place |
| Backup / restore / migration rollback | encrypted backup restored into an isolated container (15 checks incl. evidence hashes); migration applied to a restored copy, rolled back, schemas compared | `npm run backup:verify`, `npm run migration:rollback-check` | In place |
| Static analysis, dependency and image scanning | ESLint (0 warnings), `tsc`, `npm audit` gate, Trivy, SBOM | `npm run lint`, `typecheck`, `audit:gate`, `sbom` | In place (CI workflow defined, **never run on a runner**) |
| Load / performance, real device, malware scan, restore at scale | – | – | **Not done** |

## Conventions

- Tests never live in `src/app/` (Expo Router would treat them as routes).
- Query by role/label/text first; `testID` for structural elements.
- RNTL 14: `render`, `fireEvent` are async – always `await`. Do not use Jest fake timers with RNTL async render.
- Don't ship fake data in the app to make tests pass; mock at the boundary in tests instead.

- API integration tests boot the real `AppModule` with `configureApp()` – the same pipeline as production.
- The integration DB is wiped and migrated with `prisma migrate deploy` on each run; guard: name must end in `_test`.

- Auth tests: most API tests sign tokens with an in-memory test key (`test/token-factory.ts`, injected via the
  `JWKS_KEY_SOURCE` provider); `auth-keycloak.int-spec.ts` proves the same with real Keycloak tokens.

- Reporting tests: native modules are mocked only at the module boundary (fake file system, camera handle,
  permission states); the submission engine runs against a fake server (`report-submission.test.ts`) and, in the
  API suite, against real PostgreSQL + MinIO. Network interruption is simulated by destroying the socket mid-upload.

- Media upload tests use real files: decodable JPEGs with EXIF/GPS (generated with sharp), PNG, a HEIC-like container, and valid MP4/MOV containers (`buildMp4`) with a chosen
  duration. Interruptions are real: the HTTP connection to the presigned URL is destroyed mid-body. URL expiry is tested with a 2-second TTL in its own test file.

- Run the whole integration suite with `npm run test:api:integration` (needs `DEV_PORTS=1`; it creates and drops its own `<db>_test` database, three test buckets and a `tg_api_test` role). Pass Jest options after `--` (use absolute paths for `--outputFile`).
- Keep `npm run lint` at zero warnings; a new database table needs an entry in `infrastructure/docker/postgres/app-role-grants.sql` or the integration suite (which runs as the runtime role) fails.

Reports: [pre-Phase-7](../reviews/pre-phase-7-test-report.md), [Phase 1](phase-1-test-report.md), [Phase 2](phase-2-test-report.md), [Phase 3](phase-3-test-report.md),
[Phase 4](phase-4-test-report.md), [Phase 5](phase-5-test-report.md).

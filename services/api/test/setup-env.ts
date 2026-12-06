/**
 * Runs before each integration test file is loaded. ConfigModule.forRoot() validates the
 * environment when AppModule is imported, so variables must exist before any import.
 *
 * Default auth config trusts the in-memory test issuer (token-factory.ts). The Keycloak test
 * file switches to the real issuer before importing the app.
 */
import { TEST_AUDIENCE, TEST_ISSUER } from './token-factory.js';

if (!process.env.TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL not set – use scripts/test-api-integration.sh');
}
delete process.env.AUTH_DEV_HEADER_ENABLED;
delete process.env.AUTH_OIDC_JWKS_URI;
Object.assign(process.env, {
  NODE_ENV: 'test',
  // The application runs as the least-privilege role (global-setup); fixtures use TEST_DATABASE_URL directly.
  DATABASE_URL: process.env.TEST_APP_DATABASE_URL ?? process.env.TEST_DATABASE_URL,
  AUTH_OIDC_ISSUER: TEST_ISSUER,
  AUTH_OIDC_AUDIENCE: TEST_AUDIENCE,
  STORAGE_ENDPOINT: process.env.TEST_STORAGE_ENDPOINT ?? 'http://127.0.0.1:19000',
  STORAGE_BUCKET: process.env.TEST_STORAGE_BUCKET ?? 'tg-evidence-test',
  STORAGE_ACCESS_KEY: process.env.TEST_STORAGE_ACCESS_KEY ?? 'missing',
  STORAGE_SECRET_KEY: process.env.TEST_STORAGE_SECRET_KEY ?? 'missing-secret',
  STORAGE_PUBLIC_ENDPOINT: process.env.TEST_STORAGE_PUBLIC_ENDPOINT ?? 'http://127.0.0.1:19100',
  STORAGE_PRESIGN_ACCESS_KEY: process.env.TEST_STORAGE_PRESIGN_ACCESS_KEY ?? 'missing',
  STORAGE_PRESIGN_SECRET_KEY: process.env.TEST_STORAGE_PRESIGN_SECRET_KEY ?? 'missing-secret',
  UPLOAD_URL_TTL_SECONDS: process.env.TEST_UPLOAD_URL_TTL_SECONDS ?? '900',
  // Smallest part size S3 allows → multipart tests stay fast.
  UPLOAD_PART_SIZE_BYTES: String(5 * 1024 * 1024),
  // Rate limits would throttle the test suite itself; rate-limit.int-spec.ts sets low values before importing the app.
  RATE_LIMIT_IP_PER_MINUTE: '1000000',
  RATE_LIMIT_USER_PER_MINUTE: '1000000',
  RATE_LIMIT_WRITE_PER_MINUTE: '1000000',
  METRICS_PORT: process.env.TEST_METRICS_PORT ?? '0', // the metrics test opts in explicitly
  MEDIA_SWEEP_INTERVAL_MS: '0', // tests call ThumbnailService.sweep() directly
  SWAGGER_ENABLED: 'true', // reset per file; swagger-disabled.int-spec overrides it after this runs
  LOG_LEVEL: 'silent',
});

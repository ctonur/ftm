import { validateEnv } from './env.js';

const base = {
  DATABASE_URL: 'postgresql://u:p@db:5432/x',
  AUTH_OIDC_ISSUER: 'http://localhost:8180/realms/trafik-gozu',
  STORAGE_ENDPOINT: 'http://minio:9000',
  STORAGE_ACCESS_KEY: 'tg-api',
  STORAGE_SECRET_KEY: 'secret-123456',
  STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9100',
  STORAGE_PRESIGN_ACCESS_KEY: 'tg-presign',
  STORAGE_PRESIGN_SECRET_KEY: 'presign-123456',
};

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv(base);
    expect(env).toMatchObject({ NODE_ENV: 'development', PORT: 8080, LOG_LEVEL: 'info', AUTH_OIDC_AUDIENCE: 'trafik-gozu-api', AUTH_CLOCK_TOLERANCE_SECONDS: 30 });
  });

  it('requires a postgres DATABASE_URL', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ DATABASE_URL: 'mysql://x' })).toThrow(/postgresql/);
  });

  it('coerces and bounds PORT', () => {
    expect(validateEnv({ ...base, PORT: '3000' }).PORT).toBe(3000);
    expect(() => validateEnv({ ...base, PORT: '70000' })).toThrow(/PORT/);
  });

  it('requires an OIDC issuer URL', () => {
    expect(() => validateEnv({ ...base, AUTH_OIDC_ISSUER: undefined })).toThrow(/AUTH_OIDC_ISSUER/);
    expect(() => validateEnv({ ...base, AUTH_OIDC_ISSUER: 'not a url' })).toThrow(/AUTH_OIDC_ISSUER/);
  });

  it('requires an https issuer in production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/https/);
    expect(validateEnv({ ...base, NODE_ENV: 'production', AUTH_OIDC_ISSUER: 'https://sso.example.gov.tr/realms/trafik-gozu' }).NODE_ENV).toBe('production');
  });

  it('requires evidence storage settings', () => {
    expect(() => validateEnv({ ...base, STORAGE_ENDPOINT: undefined })).toThrow(/STORAGE_ENDPOINT/);
    expect(() => validateEnv({ ...base, STORAGE_BUCKET: 'Bad_Bucket' })).toThrow(/STORAGE_BUCKET/);
  });

  it('requires the device-facing gateway URL and separate presign credentials', () => {
    expect(() => validateEnv({ ...base, STORAGE_PUBLIC_ENDPOINT: undefined })).toThrow(/STORAGE_PUBLIC_ENDPOINT/);
    expect(() => validateEnv({ ...base, STORAGE_PRESIGN_ACCESS_KEY: undefined })).toThrow(/STORAGE_PRESIGN_ACCESS_KEY/);
    expect(() => validateEnv({ ...base, STORAGE_PRESIGN_SECRET_KEY: 'short' })).toThrow(/STORAGE_PRESIGN_SECRET_KEY/);
  });

  it('applies upload defaults and bounds (short-lived URLs, S3 part-size minimum)', () => {
    expect(validateEnv(base)).toMatchObject({
      UPLOAD_URL_TTL_SECONDS: 900,
      DOWNLOAD_URL_TTL_SECONDS: 300,
      UPLOAD_SESSION_TTL_SECONDS: 86400,
      UPLOAD_PART_SIZE_BYTES: 16 * 1024 * 1024,
      STORAGE_REGION: 'us-east-1',
    });
    expect(() => validateEnv({ ...base, UPLOAD_URL_TTL_SECONDS: '7200' })).toThrow(/UPLOAD_URL_TTL_SECONDS/);
    expect(() => validateEnv({ ...base, DOWNLOAD_URL_TTL_SECONDS: '0' })).toThrow(/DOWNLOAD_URL_TTL_SECONDS/);
    expect(() => validateEnv({ ...base, UPLOAD_PART_SIZE_BYTES: String(1024 * 1024) })).toThrow(/UPLOAD_PART_SIZE_BYTES/);
  });

  it('applies safe defaults for rate limiting, request size, proxy trust and the pool', () => {
    expect(validateEnv(base)).toMatchObject({
      RATE_LIMIT_ENABLED: 'true',
      RATE_LIMIT_IP_PER_MINUTE: 600,
      RATE_LIMIT_USER_PER_MINUTE: 120,
      RATE_LIMIT_WRITE_PER_MINUTE: 30,
      TRUST_PROXY_HOPS: 0,
      REQUEST_BODY_LIMIT: '100kb',
      DATABASE_POOL_MAX: 10,
    });
    expect(validateEnv(base).SWAGGER_ENABLED).toBeUndefined(); // bootstrap: on in development, off in production
  });

  it('rejects out-of-range limits', () => {
    expect(() => validateEnv({ ...base, RATE_LIMIT_WRITE_PER_MINUTE: '0' })).toThrow(/RATE_LIMIT_WRITE_PER_MINUTE/);
    expect(() => validateEnv({ ...base, TRUST_PROXY_HOPS: '50' })).toThrow(/TRUST_PROXY_HOPS/);
    expect(() => validateEnv({ ...base, REQUEST_BODY_LIMIT: 'huge' })).toThrow(/REQUEST_BODY_LIMIT/);
    expect(() => validateEnv({ ...base, DATABASE_POOL_MAX: '1000' })).toThrow(/DATABASE_POOL_MAX/);
  });

  it('validates CLOCK_SKEW_WARNING_SEC: optional, integer >= 0, default 300, invalid fails loudly', () => {
    expect(validateEnv(base).CLOCK_SKEW_WARNING_SEC).toBe(300);
    expect(validateEnv({ ...base, CLOCK_SKEW_WARNING_SEC: '' }).CLOCK_SKEW_WARNING_SEC).toBe(300);
    expect(validateEnv({ ...base, CLOCK_SKEW_WARNING_SEC: '60' }).CLOCK_SKEW_WARNING_SEC).toBe(60);
    expect(validateEnv({ ...base, CLOCK_SKEW_WARNING_SEC: '0' }).CLOCK_SKEW_WARNING_SEC).toBe(0);
    for (const bad of ['-1', '1.5', 'abc', 'NaN']) {
      expect(() => validateEnv({ ...base, CLOCK_SKEW_WARNING_SEC: bad })).toThrow(/CLOCK_SKEW_WARNING_SEC/);
    }
  });

  it('refuses the removed X-User-Id dev header setting (no silent fallback)', () => {
    expect(() => validateEnv({ ...base, AUTH_DEV_HEADER_ENABLED: 'false' })).toThrow(/was removed/);
  });
});

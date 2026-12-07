import 'reflect-metadata';
import { plainToInstance, Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUrl, Matches, Max, Min, validateSync } from 'class-validator';

const urlOpts = { require_tld: false, require_protocol: true, protocols: ['http', 'https'] };

/** Validated process environment. The app refuses to start if this fails. */
export class EnvironmentVariables {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT = 8080;

  @IsString()
  @Matches(/^postgres(ql)?:\/\//, { message: 'DATABASE_URL must be a postgresql:// URL' })
  DATABASE_URL!: string;

  @IsIn(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  LOG_LEVEL: string = 'info';

  /** Human-readable logs for local `start:dev` only (requires the pino-pretty dev dependency). */
  @IsIn(['true', 'false'])
  LOG_PRETTY: 'true' | 'false' = 'false';

  /** Comma-separated list of allowed CORS origins. Empty = CORS disabled. */
  @IsOptional()
  @IsString()
  CORS_ORIGINS?: string;

  /** Swagger UI + OpenAPI document. Unset = on in development/test, OFF in production. */
  @IsOptional()
  @IsIn(['true', 'false'])
  SWAGGER_ENABLED?: 'true' | 'false';

  // ---- Authentication (OIDC access tokens issued by Keycloak) – ADR-0009 ----

  /** Exact expected `iss` claim, e.g. http://localhost:8180/realms/trafik-gozu */
  @IsUrl(urlOpts)
  AUTH_OIDC_ISSUER!: string;

  /** Expected `aud` claim (the API's audience). */
  @IsString()
  @Matches(/^[A-Za-z0-9._:-]+$/)
  AUTH_OIDC_AUDIENCE: string = 'trafik-gozu-api';

  /**
   * JWKS URL used to fetch signing keys. Defaults to `<issuer>/protocol/openid-connect/certs`.
   * Set separately when the API reaches Keycloak on an internal hostname (containers).
   */
  @IsOptional()
  @IsUrl(urlOpts)
  AUTH_OIDC_JWKS_URI?: string;

  /** Allowed clock skew in seconds for exp/nbf/iat checks. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(120)
  AUTH_CLOCK_TOLERANCE_SECONDS = 30;

  // ---- Rate limiting, request limits, database pool – ADR-0013 ----

  @IsIn(['true', 'false'])
  RATE_LIMIT_ENABLED: 'true' | 'false' = 'true';

  /** All routes together, per client IP (checked before authentication). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  RATE_LIMIT_IP_PER_MINUTE = 600;

  /** Per authenticated user and route. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  RATE_LIMIT_USER_PER_MINUTE = 120;

  /** Per user for expensive routes (create report, upload/download authorization, verification). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  RATE_LIMIT_WRITE_PER_MINUTE = 30;

  /** Number of reverse proxies in front of the API whose X-Forwarded-For is trusted (0 = none, use the socket address). */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  TRUST_PROXY_HOPS = 0;

  /** Maximum JSON request body (evidence bytes never travel as JSON). */
  @Matches(/^\d{1,4}(kb|mb)$/i, { message: 'REQUEST_BODY_LIMIT must look like 100kb or 1mb' })
  REQUEST_BODY_LIMIT: string = '100kb';

  /** Maximum PostgreSQL connections held by this API instance. Keep (instances × this) below the server's max_connections. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  DATABASE_POOL_MAX = 10;

  // ---- Report time hints ----

  /**
   * Threshold (seconds) above which the derived `clock_skew` time warning is shown to reviewers
   * (|server receive time - device capture time|). Optional; blank or unset = 300. Must be an integer >= 0
   * (0 = warn on any skew). Invalid values stop the app at startup instead of silently falling back.
   * Not to be confused with the 5-minute tolerance for future timestamps (`CLOCK_SKEW_MS` in ReportsService).
   */
  @Transform(({ value }) => (value === undefined || (typeof value === 'string' && value.trim() === '') ? 300 : Number(value)))
  @IsInt()
  @Min(0)
  CLOCK_SKEW_WARNING_SEC = 300;

  // ---- Observability (docs/observability/observability-architecture.md) ----

  /** Prometheus /metrics on its own internal port. 0 = disabled. Never publish it and never route it through an ingress. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(65535)
  METRICS_PORT = 9464;

  /** Bind address of the metrics port (loopback by default; containers set 0.0.0.0 on the internal network). */
  @IsString()
  @Matches(/^[0-9a-fA-F:.]+$/, { message: 'METRICS_HOST must be an IP address' })
  METRICS_HOST: string = '127.0.0.1';

  /** How often the API re-queues derived-preview jobs that were interrupted (restart/crash). 0 = off. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(3_600_000)
  MEDIA_SWEEP_INTERVAL_MS = 60_000;

  // ---- Evidence object storage (MinIO / S3-compatible) – ADR-0010 ----

  /** e.g. http://minio:9000 */
  @IsUrl(urlOpts)
  STORAGE_ENDPOINT!: string;

  @IsString()
  @Matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, { message: 'STORAGE_BUCKET must be a valid bucket name' })
  STORAGE_BUCKET: string = 'tg-evidence';

  @IsString()
  @Matches(/^.{3,}$/)
  STORAGE_ACCESS_KEY!: string;

  @IsString()
  @Matches(/^.{8,}$/)
  STORAGE_SECRET_KEY!: string;

  /** Fixed region: lets presigned URLs be computed offline (MinIO default). */
  @IsString()
  @Matches(/^[a-z0-9-]{2,32}$/)
  STORAGE_REGION: string = 'us-east-1';

  // ---- Direct (presigned) uploads – ADR-0011 ----

  /**
   * Base URL of the storage gateway as seen by DEVICES (e.g. http://localhost:9100 or a LAN/TLS host).
   * Presigned URLs are signed for this host; the gateway forwards them to MinIO unchanged.
   */
  @IsUrl(urlOpts)
  STORAGE_PUBLIC_ENDPOINT!: string;

  /** Staging bucket for client uploads (default `<STORAGE_BUCKET>-uploads`). */
  @IsOptional()
  @Matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
  STORAGE_UPLOADS_BUCKET?: string;

  /** Bucket for derived thumbnails/previews (default `<STORAGE_BUCKET>-derived`). */
  @IsOptional()
  @Matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
  STORAGE_DERIVED_BUCKET?: string;

  /**
   * Credentials used ONLY to sign URLs for devices. This MinIO user may PUT into the staging bucket
   * and GET evidence/derived objects – nothing else – so a URL can never do more than that.
   */
  @IsString()
  @Matches(/^.{3,}$/)
  STORAGE_PRESIGN_ACCESS_KEY!: string;

  @IsString()
  @Matches(/^.{8,}$/)
  STORAGE_PRESIGN_SECRET_KEY!: string;

  /** Lifetime of a presigned upload URL (seconds). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  UPLOAD_URL_TTL_SECONDS = 900;

  /** Lifetime of an upload reference; URLs for missing parts can be re-issued until then. */
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(7 * 24 * 3600)
  UPLOAD_SESSION_TTL_SECONDS = 24 * 3600;

  /** Lifetime of a presigned download URL (seconds). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  DOWNLOAD_URL_TTL_SECONDS = 300;

  /** Multipart part size; files up to this size use a single PUT. S3 minimum is 5 MiB. */
  @Type(() => Number)
  @IsInt()
  @Min(5 * 1024 * 1024)
  @Max(512 * 1024 * 1024)
  UPLOAD_PART_SIZE_BYTES = 16 * 1024 * 1024;

  /** Max time for one HTTP request (large video uploads over mobile networks). */
  @Type(() => Number)
  @IsInt()
  @Min(30_000)
  @Max(3_600_000)
  UPLOAD_REQUEST_TIMEOUT_MS = 20 * 60_000;
}

export function validateEnv(config: Record<string, unknown>): EnvironmentVariables {
  if ('AUTH_DEV_HEADER_ENABLED' in config) {
    // Removed in Phase 3 (ADR-0009). Fail loudly instead of silently ignoring a stale setting.
    throw new Error('Invalid environment configuration:\n  - AUTH_DEV_HEADER_ENABLED was removed; the API only accepts OIDC bearer tokens');
  }
  const validated = plainToInstance(EnvironmentVariables, config, { enableImplicitConversion: true });
  const errors = validateSync(validated, { skipMissingProperties: false });
  if (errors.length > 0) {
    const details = errors.map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`);
    throw new Error(`Invalid environment configuration:\n  - ${details.join('\n  - ')}`);
  }
  if (validated.NODE_ENV === 'production' && !validated.AUTH_OIDC_ISSUER.startsWith('https://')) {
    throw new Error('Invalid environment configuration:\n  - AUTH_OIDC_ISSUER must use https:// in production');
  }
  return validated;
}

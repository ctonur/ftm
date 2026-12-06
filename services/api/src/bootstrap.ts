import { ValidationPipe, VersioningType, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { APP_VERSION } from './version.js';

export const GLOBAL_PREFIX = 'api';
export const SWAGGER_PATH = 'api/docs';

/**
 * Applies global HTTP configuration. Shared by main.ts and the integration tests so
 * tests exercise exactly the production pipeline.
 */
export function configureApp(app: INestApplication): void {
  const config = app.get(ConfigService);

  app.useLogger(app.get(Logger));

  // Client IPs (rate limiting, audit log) are only trusted from proxies we were told about.
  const hops = config.get<number>('TRUST_PROXY_HOPS') ?? 0;
  if (hops > 0) (app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void }).set('trust proxy', hops);
  // JSON bodies are small by design; media bytes go to object storage, never through a JSON body.
  (app as NestExpressApplication).useBodyParser('json', { limit: config.get<string>('REQUEST_BODY_LIMIT') ?? '100kb' });
  app.setGlobalPrefix(GLOBAL_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
      stopAtFirstError: false,
    }),
  );

  // Swagger UI needs inline scripts/styles; everything else gets the strict default CSP.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
        },
      },
    }),
  );

  // API responses carry personal data (reports, locations, evidence metadata): never let a browser or proxy cache them.
  app.use((req: { path: string }, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    if (!req.path.startsWith(`/${SWAGGER_PATH}`)) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const origins = (config.get<string>('CORS_ORIGINS') ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length > 0) {
    app.enableCors({ origin: origins, exposedHeaders: ['x-correlation-id', 'x-trace-id', 'retry-after', 'ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset'] });
  }

  app.enableShutdownHooks();

  // Interactive API docs are on by default for development and OFF by default in production (set SWAGGER_ENABLED=true to opt in).
  const swagger = config.get<string>('SWAGGER_ENABLED') ?? (config.get<string>('NODE_ENV') === 'production' ? 'false' : 'true');
  if (swagger !== 'false') {
    SwaggerModule.setup(SWAGGER_PATH, app, buildOpenApiDocument(app), {
      jsonDocumentUrl: `${SWAGGER_PATH}/openapi.json`,
      yamlDocumentUrl: `${SWAGGER_PATH}/openapi.yaml`,
    });
  }
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const doc = new DocumentBuilder()
    .setTitle('Trafik Gözü API')
    .setDescription(
      'Citizen traffic-violation reporting API. All responses use the `{ data, meta }` / `{ error, meta }` envelope ' +
        'and carry an `X-Correlation-Id` header. Authentication: OIDC bearer access tokens from Keycloak (ADR-0009). AI output is advisory only; no endpoint issues fines (ADR-0005).',
    )
    .setVersion(APP_VERSION)
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Keycloak access token (realm trafik-gozu)' })
    .addTag('health')
    .addTag('auth')
    .addTag('reports')
    .build();
  return SwaggerModule.createDocument(app, doc);
}

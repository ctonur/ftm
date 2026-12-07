import type { Params } from 'nestjs-pino';
import { genReqId } from '../http/correlation-id.js';
import type { TraceContext } from '../http/trace-context.js';
import { COORDINATE_REDACT_PATHS, errSerializer, scrubUrl } from './redact.js';

/**
 * Structured JSON logs (pino). Every request log line carries `correlationId`.
 * Sensitive headers/fields are redacted. Human-readable output only with LOG_PRETTY=true (local dev).
 */
export function buildLoggerParams(env: { NODE_ENV: string; LOG_LEVEL: string; LOG_PRETTY?: string }): Params {
  // Opt-in only: containers/production always emit JSON (pino-pretty is a dev dependency).
  const pretty = env.LOG_PRETTY === 'true';
  return {
    pinoHttp: {
      level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
      genReqId,
      // Adds `correlationId` to every log line emitted with the request-scoped logger.
      quietReqLogger: true,
      customAttributeKeys: { reqId: 'correlationId' },
      // OpenTelemetry log-correlation field names, so a log backend can jump from a log line to its trace.
      customProps: (req) => {
        const t = (req as { traceContext?: TraceContext }).traceContext;
        return t ? { trace_id: t.traceId, span_id: t.spanId } : {};
      },
      base: { service: 'trafik-gozu-api' },
      timestamp: () => `,"time":"${new Date().toISOString()}"`,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          '*.password',
          '*.token',
          '*.email',
          // Raw coordinates are personal data (Phase 6 rule 7). Coordinates inside TEXT (tg_point() DB errors, WKT) are
          // handled by the `err` serializer and the `url` scrub below.
          ...COORDINATE_REDACT_PATHS,
        ],
        censor: '[REDACTED]',
      },
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({ method: req.method, url: scrubUrl(req.url) }),
        err: errSerializer,
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      autoLogging: { ignore: (req) => req.url === '/api/v1/health/live' },
      ...(pretty ? { transport: { target: 'pino-pretty', options: { singleLine: true } } } : {}),
    },
  };
}

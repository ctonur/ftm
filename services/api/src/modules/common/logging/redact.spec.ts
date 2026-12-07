import { Writable } from 'node:stream';
import { pino } from 'pino';
import { Prisma } from '../../../generated/prisma/client.js';
import { buildLoggerParams } from './logger.config.js';
import { errSerializer, scrubCoordinates, scrubDeep, scrubUrl } from './redact.js';

/** What the tg_point() function raises (migration pre_phase7_hardening), as PostgreSQL/Prisma surface it. */
const TG_POINT_MESSAGE = 'coordinates out of range: longitude 191.234567 latitude -95.7654321';

describe('scrubCoordinates', () => {
  it.each([
    [TG_POINT_MESSAGE, 'coordinates out of range: longitude [REDACTED] latitude [REDACTED]'],
    ['ERROR: coordinates out of range: longitude 29.0123 latitude 41.0456', 'ERROR: coordinates out of range: longitude [REDACTED] latitude [REDACTED]'],
    ['coordinates out of range: longitude NaN latitude Infinity', 'coordinates out of range: longitude [REDACTED] latitude [REDACTED]'],
    ['{"latitude":41.0456,"longitude":-29.5e0}', '{"latitude":[REDACTED],"longitude":[REDACTED]}'],
    ['GET /api/v1/x?lat=41.0456&lng=29.0123', 'GET /api/v1/x?lat=[REDACTED]&lng=[REDACTED]'],
    ['invalid geometry SRID=4326;POINT(28.9784 41.0082)', 'invalid geometry SRID=4326;POINT([REDACTED])'],
    ['POINT Z (28.97 41.01 3)', 'POINT([REDACTED])'],
  ])('%s', (input, expected) => {
    expect(scrubCoordinates(input)).toBe(expected);
  });

  it('leaves unrelated text alone', () => {
    const s = 'latency 250ms, lat tolerance high, pointer to Point of Sale, SELECT 41 FROM x';
    expect(scrubCoordinates(s)).toBe(s);
  });
});

describe('errSerializer', () => {
  it('scrubs message, stack and Prisma meta of a tg_point() failure; keeps the error code', () => {
    const err = new Prisma.PrismaClientKnownRequestError(`Invalid raw query. Code: 23514. Message: ERROR: ${TG_POINT_MESSAGE}`, {
      code: 'P2010',
      clientVersion: 'test',
      meta: { code: '23514', message: `ERROR: ${TG_POINT_MESSAGE}` },
    });
    const out = JSON.stringify(errSerializer(err));
    expect(out).not.toMatch(/191\.234567|95\.7654321/);
    expect(out).toContain('P2010');
    expect(out).toContain('23514');
    expect(out).toContain('[REDACTED]');
  });

  it('plain Error and non-Error values', () => {
    expect(JSON.stringify(errSerializer(new Error('POINT(1.5 2.5) bad')))).not.toMatch(/1\.5 2\.5/);
    expect(errSerializer('latitude 41.5')).toBe('latitude [REDACTED]');
  });
});

describe('scrubDeep / scrubUrl', () => {
  it('redacts coordinate keys at any depth and strings inside arrays; survives cycles', () => {
    const a: Record<string, unknown> = { items: [{ note: 'longitude 12.5' }], location: { latitude: 41.1, longitude: 29.1, accuracyM: 5 } };
    a.self = a;
    const out = JSON.stringify(scrubDeep(a));
    expect(out).not.toMatch(/41\.1|29\.1|12\.5/);
    expect(out).toContain('"accuracyM":5');
  });

  it('scrubUrl strips coordinate query values only', () => {
    expect(scrubUrl('/api/v1/reports/abc?page=2&lat=41.01&lon=29.02')).toBe('/api/v1/reports/abc?page=2&lat=[REDACTED]&lon=[REDACTED]');
  });
});

describe('real pino output with the production logger config', () => {
  function logger(lines: string[]) {
    const opts = buildLoggerParams({ NODE_ENV: 'development', LOG_LEVEL: 'info' }).pinoHttp as Record<string, unknown>;
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    // keep only plain pino options (the rest are pino-http specific)
    const { level, base, redact, serializers } = opts as { level: string; base: object; redact: object; serializers: object };
    return pino({ level, base, redact, serializers } as pino.LoggerOptions, sink);
  }

  it('no raw lat/lng in structured fields, error objects or URLs (tg_point error included)', () => {
    const lines: string[] = [];
    const log = logger(lines);
    log.error({ err: new Error(`ERROR: ${TG_POINT_MESSAGE}`), correlationId: 'c1', code: 'INTERNAL_ERROR' }, 'Unhandled error');
    log.info({ location: { latitude: 41.0456789, longitude: 29.0123456, accuracyM: 8 } }, 'location saved');
    log.info({ body: { location: { latitude: 41.0456789, longitude: 29.0123456 }, deviceFix: { latitude: 41.0456789, longitude: 29.0123456 } } }, 'draft');
    log.info({ latitude: 41.0456789, longitude: 29.0123456, deviceFix: { latitude: 41.0456789, longitude: 29.0123456 } }, 'flat');
    log.info({ req: { id: 'x', method: 'GET', url: '/api/v1/x?lat=41.0456789&lng=29.0123456' } }, 'request completed');

    const all = lines.join('');
    expect(all).not.toMatch(/191\.234567|95\.7654321|41\.0456789|29\.0123456/);
    expect(all).toContain('"accuracyM":8'); // non-coordinate fields stay useful
    expect(all).toContain('INTERNAL_ERROR');
    expect(lines).toHaveLength(5);
  });
});

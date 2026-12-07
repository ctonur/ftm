/**
 * Coordinate scrubbing for log lines (Phase 6 rule 7 / TG-0031). Raw latitude/longitude is personal data and never goes
 * to logs, traces or error reports. Two layers cover the two ways it can get there:
 *   1. structured fields named latitude/longitude/deviceFix → pino `redact` paths (`COORDINATE_REDACT_PATHS`)
 *   2. coordinates embedded in TEXT: error messages, stacks, Prisma `meta`, URLs. The `tg_point()` database function
 *      raises `coordinates out of range: longitude % latitude %`, and Prisma/PostGIS errors may echo `POINT(x y)`.
 *      `scrubCoordinates` rewrites these; `errSerializer` applies it to every logged `err`.
 */
import { stdSerializers } from 'pino';

export const REDACTED = '[REDACTED]';

/** `longitude 91`, `latitude: 41.2`, `"lat":41.2`, `lng=29` … followed by a number (or NaN/Infinity). */
const NAMED_COORDINATE = /(\b(?:longitude|latitude|lng|lon|lat)\b["']?\s*[:=]?\s*)[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|(\b(?:longitude|latitude|lng|lon|lat)\b["']?\s*[:=]?\s*)(?:NaN|[-+]?Infinity)/gi;
/** WKT/EWKT `POINT(28.97 41.01)`, `POINT Z (...)`, `SRID=4326;POINT(...)`. */
const WKT_POINT = /\bPOINT\s*(?:Z|M|ZM)?\s*\([^)]*\)/gi;

/** Rewrites coordinates inside free text to `[REDACTED]`. Safe on any string; returns the input when nothing matches. */
export function scrubCoordinates(text: string): string {
  return text
    .replace(NAMED_COORDINATE, (_m, a?: string, b?: string) => `${a ?? b}${REDACTED}`)
    .replace(WKT_POINT, `POINT(${REDACTED})`);
}

/** Deep-scrubs every string inside a value (depth/size-bounded; cyclic structures are cut). */
export function scrubDeep(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return scrubCoordinates(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 6 || seen.has(value)) return value === null ? value : '[Truncated]';
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => scrubDeep(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).slice(0, 100)) {
    out[k] = /^(?:latitude|longitude|lat|lng|lon)$/i.test(k) ? REDACTED : scrubDeep(v, depth + 1, seen);
  }
  return out;
}

/** pino `err` serializer: standard serialisation (type, message, stack, own props such as Prisma `code`/`meta`), then scrubbed. */
export function errSerializer(err: unknown): unknown {
  if (!(err instanceof Error)) return scrubDeep(err);
  return scrubDeep(stdSerializers.err(err));
}

/** Request URL for logs: path as sent, with any coordinate-looking query values scrubbed (`?lat=41.0&lng=29.0`). */
export function scrubUrl(url: string): string {
  return scrubCoordinates(url);
}

/**
 * pino `redact` paths for structured coordinate fields. pino's `*` matches exactly one level, so several depths are listed
 * (request-shaped objects, `location`, `deviceFix`, and one level of wrapping such as `{ data: { location: … } }`).
 */
export const COORDINATE_REDACT_PATHS: string[] = [
  'latitude',
  'longitude',
  'deviceFix',
  '*.latitude',
  '*.longitude',
  '*.deviceFix',
  '*.*.latitude',
  '*.*.longitude',
  '*.*.deviceFix',
  '*.*.*.latitude',
  '*.*.*.longitude',
];

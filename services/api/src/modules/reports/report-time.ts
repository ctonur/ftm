/**
 * Faz 6 time helpers for reports (docs/location/gps-and-time.md section 6.3). Pure functions, no I/O:
 * the `X-Client-Time` header, the clock skew measured from it, IANA time zone validation and the read-time `timeWarnings`.
 *
 * Reminder of the trust model: the device clock, the device time zone and the header are CLIENT CLAIMS. Server times
 * (`createdAt`, `uploadedAt`) stay the only trustworthy references; everything here produces hints for reviewers, never a verdict.
 */

/** Name of the request header the client sends its own clock in (POST /reports only). */
export const CLIENT_TIME_HEADER = 'x-client-time';
/** Longest accepted header value (`2026-12-06T10:15:00.000+03:00` is 29 characters). */
export const CLIENT_TIME_MAX_LENGTH = 40;
/** Default `CLOCK_SKEW_WARNING_SEC` (seconds). Not to be confused with CLOCK_SKEW_MS, the tolerance for future timestamps. */
export const DEFAULT_CLOCK_SKEW_WARNING_SEC = 300;
/** The clock skew column accepts +-10 years (seconds); larger measurements are clamped to the boundary. */
export const MAX_CLOCK_SKEW_SEC = 315_360_000;

export type TimeWarning = 'clock_skew' | 'timezone_offset_mismatch';

/** Strict form: date, time, optional fraction, then `Z` or `+hh:mm` / `-hh:mm`. An offset is mandatory (an offset-less value is ambiguous). */
const CLIENT_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses the `X-Client-Time` header value.
 * @returns the instant, or `null` when the value is malformed, has no offset, has an impossible date (e.g. 31 February) or an
 *          offset outside +-14:00. The value is never echoed in errors (it is not personal data, but there is no reason to).
 */
export function parseClientTime(value: string): Date | null {
  if (value.length > CLIENT_TIME_MAX_LENGTH) return null;
  const m = CLIENT_TIME.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, tz] = m;
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number) as [number, number, number, number, number, number];
  // `new Date('2026-02-31T00:00:00Z')` silently rolls over to March: check the calendar fields round-trip.
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day ||
    hour > 23 || minute > 59 || second > 59
  ) {
    return null;
  }
  if (tz !== 'Z') {
    const offsetH = Number(tz!.slice(1, 3));
    const offsetM = Number(tz!.slice(4, 6));
    if (offsetM > 59 || offsetH * 60 + offsetM > 14 * 60) return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Clock skew in whole seconds: `clientTime - receivedAt`, positive when the device clock is AHEAD. It includes network latency
 * (a few seconds toward negative). Clamped to +-{@link MAX_CLOCK_SKEW_SEC}.
 */
export function computeClockSkewSec(clientTime: Date, receivedAt: Date): number {
  const skew = Math.round((clientTime.getTime() - receivedAt.getTime()) / 1000);
  return Math.max(-MAX_CLOCK_SKEW_SEC, Math.min(MAX_CLOCK_SKEW_SEC, skew));
}

/** True when the runtime's `Intl` time zone data knows the identifier (aliases such as `Asia/Calcutta` and case variants are accepted). */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * UTC offset (minutes east of UTC) that `timeZone` has at `instant`, DST-aware, or `null` when it cannot be determined.
 * @example timeZoneOffsetMinutes('Europe/Berlin', new Date('2026-07-01T00:00:00Z')) // 120
 */
export function timeZoneOffsetMinutes(timeZone: string, instant: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' }).formatToParts(instant);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value;
    if (!name) return null;
    if (name === 'GMT') return 0;
    const m = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name);
    if (!m) return null;
    return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  } catch {
    return null;
  }
}

export interface TimeWarningInput {
  clockSkewSec: number | null;
  deviceTimezone: string | null;
  incidentAt: Date;
  incidentUtcOffsetMin: number | null;
}

/**
 * Derives the reviewer hints at READ time (nothing is stored, so a changed threshold also re-evaluates old reports).
 * - `clock_skew`: |clockSkewSec| is above `warningSec`.
 * - `timezone_offset_mismatch`: both the time zone and the incident offset are known and the zone's offset at `incidentAt`
 *   differs from the offset the client wrote. This can be legitimate (travel, DST edge) - a hint, not a rejection.
 */
export function deriveTimeWarnings(input: TimeWarningInput, warningSec: number): TimeWarning[] {
  const warnings: TimeWarning[] = [];
  if (input.clockSkewSec !== null && Math.abs(input.clockSkewSec) > warningSec) warnings.push('clock_skew');
  if (input.deviceTimezone !== null && input.incidentUtcOffsetMin !== null) {
    const zoneOffset = timeZoneOffsetMinutes(input.deviceTimezone, input.incidentAt);
    if (zoneOffset !== null && zoneOffset !== input.incidentUtcOffsetMin) warnings.push('timezone_offset_mismatch');
  }
  return warnings;
}

/** Parses the `CLOCK_SKEW_WARNING_SEC` setting; anything that is not a non-negative integer falls back to the default (300 s). */
export function parseClockSkewWarningSec(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_CLOCK_SKEW_WARNING_SEC;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_CLOCK_SKEW_WARNING_SEC;
}

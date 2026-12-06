/**
 * Timestamp handling (docs/location/gps-and-time.md). Instants are stored in UTC (`timestamptz`); the UTC offset the
 * client reported is kept separately, because "what time was it on the citizen's clock" is lost once an instant is
 * normalised. An ISO string WITHOUT any offset is ambiguous: it is treated as UTC (deterministic, independent of the
 * server's time zone) and its offset is recorded as unknown.
 */
const OFFSET = /(Z|[+-]\d{2}(?::?\d{2})?)$/i;

export interface ParsedInstant {
  date: Date;
  /** Offset in minutes east of UTC as written by the client (+03:00 → 180, Z → 0); null when the string had none. */
  offsetMinutes: number | null;
  valid: boolean;
}

export function parseInstant(iso: string): ParsedInstant {
  const m = OFFSET.exec(iso.trim());
  let offsetMinutes: number | null = null;
  if (m) {
    const tz = m[1]!;
    if (tz.toUpperCase() === 'Z') offsetMinutes = 0;
    else {
      const digits = tz.slice(1).replace(':', '');
      const minutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || '0');
      offsetMinutes = (tz[0] === '-' ? -1 : 1) * minutes;
    }
  }
  const date = new Date(m ? iso : `${iso}Z`);
  const inRange = offsetMinutes === null || Math.abs(offsetMinutes) <= 14 * 60;
  return { date, offsetMinutes: inRange ? offsetMinutes : null, valid: !Number.isNaN(date.getTime()) && inRange };
}

/** Formats an instant with the offset the client reported (falls back to Z when unknown). */
export function formatWithOffset(date: Date, offsetMinutes: number | null): string {
  if (offsetMinutes === null || offsetMinutes === 0) return date.toISOString();
  const local = new Date(date.getTime() + offsetMinutes * 60_000).toISOString().slice(0, 23);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/**
 * Timestamps that keep the citizen's clock readable. `Date#toISOString()` always writes UTC and forgets which UTC offset the
 * device was in; the API stores the instant in UTC AND the offset the client reports (docs/location/gps-and-time.md). So times
 * sent to the API are written with the device's UTC offset at that moment (DST included): 2026-12-01T10:15:00.000+03:00.
 */
export const deviceOffsetMinutes = (date: Date): number => -date.getTimezoneOffset();

/** ISO-8601 with an explicit UTC offset (default: the device's offset at that instant). */
export function isoWithOffset(date: Date, offsetMinutes: number = deviceOffsetMinutes(date)): string {
  const local = new Date(date.getTime() + offsetMinutes * 60_000).toISOString().slice(0, 23);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

export const localNowIso = (): string => isoWithOffset(new Date());

/** Re-writes any ISO string with the device offset unless it already carries an explicit non-UTC offset. */
export function withDeviceOffset(iso: string): string {
  if (/[+-]\d{2}:?\d{2}$/.test(iso)) return iso; // an explicit offset is the original time zone – keep it
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : isoWithOffset(date);
}

/** Epoch milliseconds of an ISO string (NaN when invalid) – used to order timestamps with different offsets. */
export const instant = (iso: string): number => Date.parse(iso);

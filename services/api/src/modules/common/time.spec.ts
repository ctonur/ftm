import { formatWithOffset, parseInstant } from './time.js';

describe('parseInstant', () => {
  it('keeps the UTC instant and the client offset separately', () => {
    const p = parseInstant('2026-12-01T10:15:00+03:00');
    expect(p).toMatchObject({ valid: true, offsetMinutes: 180 });
    expect(p.date.toISOString()).toBe('2026-12-01T07:15:00.000Z');
  });

  it.each([
    ['2026-12-01T10:15:00Z', 0],
    ['2026-12-01T10:15:00-05:30', -330],
    ['2026-12-01T10:15:00+0545', 345],
    ['2026-12-01T10:15:00+14:00', 840],
    ['2026-12-01T10:15:00.123+03:00', 180],
  ])('reads the offset of %s', (iso, minutes) => {
    expect(parseInstant(iso)).toMatchObject({ valid: true, offsetMinutes: minutes });
  });

  it('treats a string without an offset as UTC (never as the server time zone) and records the offset as unknown', () => {
    const p = parseInstant('2026-12-01T10:15:00');
    expect(p.offsetMinutes).toBeNull();
    expect(p.date.toISOString()).toBe('2026-12-01T10:15:00.000Z');
  });

  it('rejects impossible values and offsets beyond ±14:00', () => {
    expect(parseInstant('not a date').valid).toBe(false);
    expect(parseInstant('2026-12-01T10:15:00+15:00').valid).toBe(false);
    expect(parseInstant('2026-13-45T10:15:00Z').valid).toBe(false);
  });
});

describe('formatWithOffset', () => {
  it('writes the instant on the client clock again', () => {
    const date = new Date('2026-12-01T07:15:00.000Z');
    expect(formatWithOffset(date, 180)).toBe('2026-12-01T10:15:00.000+03:00');
    expect(formatWithOffset(date, -330)).toBe('2026-12-01T01:45:00.000-05:30');
    expect(formatWithOffset(date, 0)).toBe('2026-12-01T07:15:00.000Z');
    expect(formatWithOffset(date, null)).toBe('2026-12-01T07:15:00.000Z');
  });

  it('round-trips with parseInstant', () => {
    for (const iso of ['2026-12-01T10:15:00.000+03:00', '2026-06-01T23:59:59.000-09:30', '2026-12-31T23:30:00.000+05:45']) {
      const p = parseInstant(iso);
      expect(formatWithOffset(p.date, p.offsetMinutes)).toBe(iso);
    }
  });
});

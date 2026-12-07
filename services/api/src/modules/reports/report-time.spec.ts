import {
  computeClockSkewSec,
  deriveTimeWarnings,
  isKnownTimeZone,
  MAX_CLOCK_SKEW_SEC,
  parseClientTime,
  parseClockSkewWarningSec,
  timeZoneOffsetMinutes,
} from './report-time.js';

describe('parseClientTime (X-Client-Time)', () => {
  it.each([
    ['2026-12-06T10:15:00.000+03:00', '2026-12-06T07:15:00.000Z'],
    ['2026-12-06T07:15:00Z', '2026-12-06T07:15:00.000Z'],
    ['2026-12-06T07:15:00.123456Z', '2026-12-06T07:15:00.123Z'],
    ['2026-12-06T02:15:00-05:00', '2026-12-06T07:15:00.000Z'],
    ['2026-12-06T21:00:00+14:00', '2026-12-06T07:00:00.000Z'],
  ])('accepts %s', (value, iso) => {
    expect(parseClientTime(value)?.toISOString()).toBe(iso);
  });

  it.each([
    ['no offset', '2026-12-06T10:15:00'],
    ['date only', '2026-12-06'],
    ['offset without colon', '2026-12-06T10:15:00+0300'],
    ['space separator', '2026-12-06 10:15:00Z'],
    ['offset beyond +14:00', '2026-12-06T10:15:00+15:00'],
    ['offset minutes 60', '2026-12-06T10:15:00+03:60'],
    ['31 February (would roll over to March)', '2026-02-31T10:15:00Z'],
    ['month 13', '2026-13-01T10:15:00Z'],
    ['hour 24', '2026-12-06T24:00:00Z'],
    ['garbage', 'yesterday'],
    ['empty', ''],
    ['unix epoch number', '1765005300'],
    ['too long', `2026-12-06T10:15:00Z${' '.repeat(40)}`],
    ['header injection attempt', '2026-12-06T10:15:00Z, 2026-12-06T10:15:00Z'],
  ])('rejects %s', (_label, value) => {
    expect(parseClientTime(value)).toBeNull();
  });
});

describe('computeClockSkewSec', () => {
  const received = new Date('2026-12-06T07:15:00.000Z');
  it('is positive when the device clock is ahead (+2 h = 7200 s)', () => {
    expect(computeClockSkewSec(new Date('2026-12-06T09:15:00.000Z'), received)).toBe(7200);
  });
  it('is negative when the device clock is behind or the network added latency', () => {
    expect(computeClockSkewSec(new Date('2026-12-06T07:14:56.000Z'), received)).toBe(-4);
  });
  it('rounds to whole seconds', () => {
    expect(computeClockSkewSec(new Date('2026-12-06T07:15:01.600Z'), received)).toBe(2);
    expect(computeClockSkewSec(new Date('2026-12-06T07:15:01.400Z'), received)).toBe(1);
  });
  it('clamps at +-10 years (the CHECK constraint boundary)', () => {
    expect(computeClockSkewSec(new Date('2999-01-01T00:00:00Z'), received)).toBe(MAX_CLOCK_SKEW_SEC);
    expect(computeClockSkewSec(new Date('1999-01-01T00:00:00Z'), received)).toBe(-MAX_CLOCK_SKEW_SEC);
  });
});

describe('time zones', () => {
  it('recognises IANA identifiers and rejects unknown ones', () => {
    expect(isKnownTimeZone('Europe/Istanbul')).toBe(true);
    expect(isKnownTimeZone('America/Argentina/Buenos_Aires')).toBe(true);
    expect(isKnownTimeZone('UTC')).toBe(true);
    expect(isKnownTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isKnownTimeZone('Not a zone')).toBe(false);
  });

  it('computes the DST-aware offset at an instant (Europe/Berlin, spring and autumn transitions)', () => {
    const berlin = (iso: string) => timeZoneOffsetMinutes('Europe/Berlin', new Date(iso));
    expect(berlin('2026-03-29T00:59:59Z')).toBe(60); // last second of CET
    expect(berlin('2026-03-29T01:00:00Z')).toBe(120); // CEST starts at 01:00 UTC
    expect(berlin('2026-10-25T00:59:59Z')).toBe(120); // last second of CEST
    expect(berlin('2026-10-25T01:00:00Z')).toBe(60); // CET again
  });

  it.each([
    ['Europe/Istanbul', '2026-12-06T00:00:00Z', 180],
    ['Asia/Kolkata', '2026-12-06T00:00:00Z', 330],
    ['Asia/Kathmandu', '2026-12-06T00:00:00Z', 345],
    ['America/St_Johns', '2026-12-06T00:00:00Z', -210],
    ['UTC', '2026-12-06T00:00:00Z', 0],
  ])('%s at %s is %i minutes', (zone, iso, expected) => {
    expect(timeZoneOffsetMinutes(zone, new Date(iso))).toBe(expected);
  });

  it('returns null for an unknown zone instead of throwing', () => {
    expect(timeZoneOffsetMinutes('Mars/Olympus_Mons', new Date())).toBeNull();
  });
});

describe('deriveTimeWarnings', () => {
  const base = { clockSkewSec: null, deviceTimezone: null, incidentAt: new Date('2026-12-06T07:15:00Z'), incidentUtcOffsetMin: null };

  it('is empty when nothing is known (old client)', () => {
    expect(deriveTimeWarnings(base, 300)).toEqual([]);
  });

  it('flags clock_skew only strictly above the threshold, in both directions', () => {
    expect(deriveTimeWarnings({ ...base, clockSkewSec: 300 }, 300)).toEqual([]);
    expect(deriveTimeWarnings({ ...base, clockSkewSec: 301 }, 300)).toEqual(['clock_skew']);
    expect(deriveTimeWarnings({ ...base, clockSkewSec: -7200 }, 300)).toEqual(['clock_skew']);
  });

  it('re-evaluates with a changed threshold (nothing is stored)', () => {
    expect(deriveTimeWarnings({ ...base, clockSkewSec: 600 }, 300)).toEqual(['clock_skew']);
    expect(deriveTimeWarnings({ ...base, clockSkewSec: 600 }, 900)).toEqual([]);
  });

  it('flags timezone_offset_mismatch when the zone offset at the incident time differs from the written offset', () => {
    const input = { ...base, deviceTimezone: 'Europe/Istanbul', incidentUtcOffsetMin: 0 };
    expect(deriveTimeWarnings(input, 300)).toEqual(['timezone_offset_mismatch']);
    expect(deriveTimeWarnings({ ...input, incidentUtcOffsetMin: 180 }, 300)).toEqual([]);
  });

  it('uses the offset in force AT the incident time (DST), not today', () => {
    const summer = { ...base, deviceTimezone: 'Europe/Berlin', incidentAt: new Date('2026-07-01T10:00:00Z') };
    expect(deriveTimeWarnings({ ...summer, incidentUtcOffsetMin: 120 }, 300)).toEqual([]);
    expect(deriveTimeWarnings({ ...summer, incidentUtcOffsetMin: 60 }, 300)).toEqual(['timezone_offset_mismatch']);
  });

  it('skips the comparison when the incident offset is unknown or the zone is not recognised', () => {
    expect(deriveTimeWarnings({ ...base, deviceTimezone: 'Europe/Istanbul', incidentUtcOffsetMin: null }, 300)).toEqual([]);
    expect(deriveTimeWarnings({ ...base, deviceTimezone: 'Mars/Olympus_Mons', incidentUtcOffsetMin: 180 }, 300)).toEqual([]);
  });

  it('can raise both warnings', () => {
    expect(deriveTimeWarnings({ ...base, clockSkewSec: 7200, deviceTimezone: 'Europe/Istanbul', incidentUtcOffsetMin: 0 }, 300)).toEqual([
      'clock_skew',
      'timezone_offset_mismatch',
    ]);
  });
});

describe('parseClockSkewWarningSec', () => {
  it.each([
    [undefined, 300],
    ['', 300],
    ['600', 600],
    ['0', 0],
    ['-5', 300],
    ['abc', 300],
    ['1.5', 300],
  ])('%p -> %i', (raw, expected) => {
    expect(parseClockSkewWarningSec(raw)).toBe(expected);
  });
});

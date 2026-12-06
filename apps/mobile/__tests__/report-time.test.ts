/** Time handling and the network-stall watchdog (pure logic, no native modules). */
import { exifDateToIso } from '@/features/report/media';
import { stallFixture } from './stall-fixture';
import { withStallWatchdog } from '@/features/report/stallWatchdog';
import { deviceOffsetMinutes, instant, isoWithOffset, localNowIso, withDeviceOffset } from '@/features/report/time';
import { incidentAtOf, type ReportDraft } from '@/features/report/types';

describe('isoWithOffset', () => {
  const d = new Date('2026-12-01T07:15:00.000Z');
  it('writes the instant on the given clock', () => {
    expect(isoWithOffset(d, 180)).toBe('2026-12-01T10:15:00.000+03:00');
    expect(isoWithOffset(d, -330)).toBe('2026-12-01T01:45:00.000-05:30');
    expect(isoWithOffset(d, 0)).toBe('2026-12-01T07:15:00.000+00:00');
    expect(isoWithOffset(d, 345)).toBe('2026-12-01T13:00:00.000+05:45');
  });

  it('always denotes the SAME instant, whatever offset is used', () => {
    for (const off of [-720, -330, 0, 60, 180, 345, 840]) expect(instant(isoWithOffset(d, off))).toBe(d.getTime());
  });

  it('defaults to the device offset at that instant (DST-aware via the platform)', () => {
    expect(isoWithOffset(d)).toMatch(/[+-]\d{2}:\d{2}$/);
    expect(instant(isoWithOffset(d))).toBe(d.getTime());
    expect(isoWithOffset(d).endsWith(isoWithOffset(d, deviceOffsetMinutes(d)).slice(-6))).toBe(true);
  });

  it('localNowIso is "now" with an explicit offset', () => {
    expect(Math.abs(instant(localNowIso()) - Date.now())).toBeLessThan(2000);
    expect(localNowIso()).toMatch(/[+-]\d{2}:\d{2}$/);
  });
});

describe('withDeviceOffset', () => {
  it('keeps an explicit offset (that IS the original time zone) and adds the device offset to UTC strings', () => {
    expect(withDeviceOffset('2026-12-01T10:15:00+03:00')).toBe('2026-12-01T10:15:00+03:00');
    expect(withDeviceOffset('2026-12-01T10:15:00-05:30')).toBe('2026-12-01T10:15:00-05:30');
    const z = withDeviceOffset('2026-12-01T07:15:00.000Z');
    expect(instant(z)).toBe(Date.parse('2026-12-01T07:15:00.000Z'));
    expect(z).toMatch(/[+-]\d{2}:\d{2}$/);
    expect(withDeviceOffset('garbage')).toBe('garbage');
  });
});

describe('EXIF capture times keep the camera\'s own time zone', () => {
  it('uses OffsetTimeOriginal when the camera wrote one', () => {
    expect(exifDateToIso({ DateTimeOriginal: '2026:11:30 09:15:00', OffsetTimeOriginal: '+03:00' })).toBe('2026-11-30T09:15:00.000+03:00');
    expect(exifDateToIso({ DateTimeOriginal: '2026:11:30 09:15:00', OffsetTimeOriginal: '-08:00' })).toBe('2026-11-30T09:15:00.000-08:00');
    expect(instant(exifDateToIso({ DateTimeOriginal: '2026:11:30 09:15:00', OffsetTimeOriginal: '+03:00' })!)).toBe(Date.parse('2026-11-30T06:15:00.000Z'));
  });

  it('assumes the device\'s local time when the EXIF has no offset, and still writes an explicit offset', () => {
    const out = exifDateToIso({ DateTimeOriginal: '2026:11:30 09:15:00' })!;
    expect(instant(out)).toBe(new Date(2026, 10, 30, 9, 15, 0).getTime());
    expect(out).toMatch(/[+-]\d{2}:\d{2}$/);
  });

  it('returns null for unusable EXIF', () => {
    expect(exifDateToIso({ DateTimeOriginal: 'garbage' })).toBeNull();
    expect(exifDateToIso(null)).toBeNull();
  });
});

describe('incidentAtOf', () => {
  const draft = (times: (string | null)[]): ReportDraft =>
    ({ createdAt: '2026-12-01T20:00:00.000Z', evidence: times.map((t, i) => ({ id: String(i), capturedAt: t })) }) as unknown as ReportDraft;

  it('picks the earliest INSTANT even when the strings carry different offsets (string sort would be wrong)', () => {
    // 10:30+03:00 = 07:30Z is EARLIER than 09:00+00:00 = 09:00Z, although "09:00…" < "10:30…" as text
    const out = incidentAtOf(draft(['2026-12-01T09:00:00.000+00:00', '2026-12-01T10:30:00.000+03:00']));
    expect(out).toBe('2026-12-01T10:30:00.000+03:00'); // and the original offset is kept
  });

  it('ignores missing and invalid times and falls back to the draft start (with an explicit offset)', () => {
    expect(incidentAtOf(draft([null, 'garbage']))).toMatch(/[+-]\d{2}:\d{2}$/);
    expect(instant(incidentAtOf(draft([])))).toBe(Date.parse('2026-12-01T20:00:00.000Z'));
  });
});

describe('withStallWatchdog (network timeout for native uploads)', () => {
  it('aborts a transfer that makes no progress', async () => {
    await expect(
      withStallWatchdog(({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), 40),
    ).rejects.toThrow('aborted');
  });

  it('keeps a slow but PROGRESSING transfer alive (each progress event re-arms the timer)', async () => {
    const out = await withStallWatchdog(async ({ onProgress, signal }) => {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 25));
        if (signal.aborted) throw new Error('aborted too early');
        onProgress();
      }
      return 'done';
    }, 60); // total 150 ms > 60 ms, but never 60 ms without progress
    expect(out).toBe('done');
  });

  it('does not leave a timer behind after success or failure', async () => {
    const stall = stallFixture();
    await withStallWatchdog(async () => 1, 10_000);
    await expect(withStallWatchdog(async () => Promise.reject(new Error('x')), 10_000)).rejects.toThrow('x');
    expect(stall.pending()).toBe(0);
  });
});

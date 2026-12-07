import sharp from 'sharp';
import { buildJpegWithExif, jpegFileTimeFromBuffer, mp4FileTime, parseExifDateTime, parseExifOffset, readJpegFileTime } from './file-time.js';
import { buildMp4, readMp4Info } from './mp4-duration.js';

const readMp4 = (buf: Buffer) => readMp4Info(async (o, l) => buf.subarray(o, o + l), buf.length);

describe('JPEG Exif capture time (gps-and-time §6.4)', () => {
  it('reads DateTimeOriginal + OffsetTimeOriginal: local − offset = UTC, offset stored in minutes', async () => {
    const jpeg = buildJpegWithExif({ dateTimeOriginal: '2026:12:06 14:30:00', offsetTimeOriginal: '+03:00' });
    const t = await jpegFileTimeFromBuffer(jpeg);
    expect(t.source).toBe('exif_original');
    expect(t.capturedAt?.toISOString()).toBe('2026-12-06T11:30:00.000Z');
    expect(t.utcOffsetMinutes).toBe(180);
  });

  it('negative and half-hour offsets', async () => {
    const west = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: '2026:03:08 23:30:00', offsetTimeOriginal: '-05:00' }));
    expect(west.capturedAt?.toISOString()).toBe('2026-03-09T04:30:00.000Z');
    expect(west.utcOffsetMinutes).toBe(-300);
    const india = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: '2026:12:06 12:00:00', offsetTimeOriginal: '+05:30' }));
    expect(india.capturedAt?.toISOString()).toBe('2026-12-06T06:30:00.000Z');
    expect(india.utcOffsetMinutes).toBe(330);
  });

  it('no offset tag: wall-clock value is taken as UTC and offset stays NULL', async () => {
    const t = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: '2026:12:06 14:30:00' }));
    expect(t).toEqual({ capturedAt: new Date('2026-12-06T14:30:00.000Z'), utcOffsetMinutes: null, source: 'exif_original' });
  });

  it('blank offset placeholder ("   :  ") counts as no offset', async () => {
    const t = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: '2026:12:06 14:30:00', offsetTimeOriginal: '   :  ' }));
    expect(t.utcOffsetMinutes).toBeNull();
    expect(t.capturedAt?.toISOString()).toBe('2026-12-06T14:30:00.000Z');
  });

  it('SubSecTimeOriginal adds milliseconds (DB precision)', async () => {
    const t = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: '2026:12:06 14:30:00', offsetTimeOriginal: '+00:00', subSecTimeOriginal: '123456' }));
    expect(t.capturedAt?.toISOString()).toBe('2026-12-06T14:30:00.123Z');
    expect(t.utcOffsetMinutes).toBe(0);
  });

  it('big-endian (MM) TIFF is read too', async () => {
    const t = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: '2026:12:06 14:30:00', offsetTimeOriginal: '+03:00', bigEndian: true }));
    expect(t.capturedAt?.toISOString()).toBe('2026-12-06T11:30:00.000Z');
  });

  it('DateTime (0x0132, modification time) is NEVER a fallback: no DateTimeOriginal → none', async () => {
    const t = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: null, fileModified: '2026:12:06 14:30:00' }));
    expect(t).toEqual({ capturedAt: null, utcOffsetMinutes: null, source: 'none' });
  });

  it('DateTimeOriginal wins over DateTime in IFD0', async () => {
    const t = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: '2026:12:06 10:00:00', fileModified: '2030:01:01 00:00:00' }));
    expect(t.capturedAt?.toISOString()).toBe('2026-12-06T10:00:00.000Z');
  });

  it.each(['0000:00:00 00:00:00', '2026:13:06 14:30:00', '2026:02:31 14:30:00', '2026-12-06 14:30:00', '                   ', '2026:12:06 24:00:00'])(
    'placeholder or invalid DateTimeOriginal "%s" → none',
    async (value) => {
      const t = await jpegFileTimeFromBuffer(buildJpegWithExif({ dateTimeOriginal: value }));
      expect(t.source).toBe('none');
    },
  );

  it('JPEG without any Exif, truncated or garbage data → none, never throws', async () => {
    const noExif = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
    expect((await jpegFileTimeFromBuffer(noExif)).source).toBe('none');
    const full = buildJpegWithExif({ dateTimeOriginal: '2026:12:06 14:30:00', offsetTimeOriginal: '+03:00' });
    for (const cut of [3, 10, 30, 60, full.length - 20]) {
      expect((await jpegFileTimeFromBuffer(full.subarray(0, cut))).source).toBe('none');
    }
    expect((await jpegFileTimeFromBuffer(Buffer.from('not a jpeg at all'))).source).toBe('none');
    expect((await jpegFileTimeFromBuffer(Buffer.alloc(0))).source).toBe('none');
  });

  it('a failing storage read is swallowed (none): metadata problems never reject the evidence', async () => {
    const t = await readJpegFileTime(async () => {
      throw new Error('storage unavailable');
    }, 10_000);
    expect(t.source).toBe('none');
  });

  it('corrupt IFD pointers cannot cause out-of-bounds reads or loops', async () => {
    const jpeg = buildJpegWithExif({ dateTimeOriginal: '2026:12:06 14:30:00' });
    const bad = Buffer.from(jpeg);
    // Exif header "Exif\0\0" starts at 6; TIFF header at 12; IFD0 offset field at 16: point it far outside the data.
    bad.writeUInt32LE(0x7fffffff, 16);
    expect((await jpegFileTimeFromBuffer(bad)).source).toBe('none');
  });
});

describe('independent cross-check of the Exif tag numbers (libvips encoder via sharp)', () => {
  // sharp/libvips writes tags BY NAME (DateTimeOriginal, OffsetTimeOriginal, ...). If our hard-coded numbers 0x9003/0x9011/
  // 0x9291/0x8769 were wrong, this file would not parse. It is the only EXIF writer available offline in this repo.
  it('reads an Exif JPEG produced by an unrelated encoder', async () => {
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888888' } })
      .withExif({
        IFD0: { DateTime: '2030:01:01 00:00:00' },
        IFD2: { DateTimeOriginal: '2026:12:06 14:30:00', OffsetTimeOriginal: '+03:00', SubSecTimeOriginal: '250' },
      })
      .jpeg()
      .toBuffer();
    const t = await jpegFileTimeFromBuffer(jpeg);
    expect(t.source).toBe('exif_original');
    expect(t.capturedAt?.toISOString()).toBe('2026-12-06T11:30:00.250Z');
    expect(t.utcOffsetMinutes).toBe(180);
  });

  it('a sharp JPEG with only DateTime (IFD0) gives none', async () => {
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888888' } })
      .withExif({ IFD0: { DateTime: '2026:12:06 14:30:00' } })
      .jpeg()
      .toBuffer();
    expect((await jpegFileTimeFromBuffer(jpeg)).source).toBe('none');
  });
});

describe('parseExifDateTime / parseExifOffset', () => {
  it('accepts a valid wall-clock value and rejects leap-day overflow', () => {
    expect(parseExifDateTime('2024:02:29 12:00:00')?.toISOString()).toBe('2024-02-29T12:00:00.000Z');
    expect(parseExifDateTime('2026:02:29 12:00:00')).toBeUndefined();
    expect(parseExifDateTime(undefined)).toBeUndefined();
  });

  it('offset range is −14:00…+14:00 and minutes < 60', () => {
    expect(parseExifOffset('+14:00')).toBe(840);
    expect(parseExifOffset('-12:00')).toBe(-720);
    expect(parseExifOffset('+14:01')).toBeNull();
    expect(parseExifOffset('+03:75')).toBeNull();
    expect(parseExifOffset('03:00')).toBeNull();
    expect(parseExifOffset(undefined)).toBeNull();
  });
});

describe('MP4 / QuickTime mvhd creation_time (gps-and-time §6.4 rule 4)', () => {
  const QT = 2_082_844_800; // 1904 → 1970
  const unix = (iso: string) => Math.floor(Date.parse(iso) / 1000) + QT;

  it('reads creation_time as UTC with a NULL offset', async () => {
    const info = await readMp4(buildMp4({ durationMs: 5000, creationTimeQuickTimeSeconds: unix('2026-12-06T11:30:00Z') }));
    const t = mp4FileTime(info.creationTimeQuickTimeSeconds);
    expect(t).toEqual({ capturedAt: new Date('2026-12-06T11:30:00.000Z'), utcOffsetMinutes: null, source: 'quicktime_mvhd' });
  });

  it('works when moov is at the end of the file (typical phone recording)', async () => {
    const info = await readMp4(buildMp4({ durationMs: 5000, moovAtEnd: true, creationTimeQuickTimeSeconds: unix('2026-12-06T11:30:00Z') }));
    expect(mp4FileTime(info.creationTimeQuickTimeSeconds).capturedAt?.toISOString()).toBe('2026-12-06T11:30:00.000Z');
  });

  it('creation_time 0 means "not set" → none', async () => {
    const info = await readMp4(buildMp4({ durationMs: 5000 }));
    expect(info.creationTimeQuickTimeSeconds).toBeNull();
    expect(mp4FileTime(info.creationTimeQuickTimeSeconds)).toEqual({ capturedAt: null, utcOffsetMinutes: null, source: 'none' });
  });

  it('out-of-range or missing raw values give none', async () => {
    expect(mp4FileTime(unix('2026-12-06T11:30:00Z')).source).toBe('quicktime_mvhd');
    expect(mp4FileTime(Number.MAX_SAFE_INTEGER).source).toBe('none');
    expect(mp4FileTime(null).source).toBe('none');
  });

  it('existing duration/size parsing is unchanged', async () => {
    const info = await readMp4(buildMp4({ durationMs: 12_000, video: { width: 1920, height: 1080, fps: 30 }, creationTimeQuickTimeSeconds: unix('2026-12-06T11:30:00Z') }));
    expect(info.durationMs).toBe(12_000);
    expect(info.width).toBe(1920);
    expect(info.fps).toBeCloseTo(30, 1);
  });
});

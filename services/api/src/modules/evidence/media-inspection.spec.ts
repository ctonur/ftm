import { buildMp4, MediaParseError, readMp4DurationMs, readMp4Info, type RangeReader } from './mp4-duration.js';
import { extensionFor, formatMatchesDeclared, sanitizeFilename, sniffFormat } from './media-inspection.js';

const reader = (buf: Buffer): RangeReader => async (o, l) => buf.subarray(o, o + l);
const ftyp = (major: string, ...compat: string[]) => {
  const body = Buffer.concat([Buffer.from(major.padEnd(4), 'latin1'), Buffer.alloc(4), ...compat.map((c) => Buffer.from(c.padEnd(4), 'latin1'))]);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length, 0);
  h.write('ftyp', 4, 'latin1');
  return Buffer.concat([h, body, Buffer.alloc(16)]);
};

describe('sniffFormat / formatMatchesDeclared (magic bytes)', () => {
  it.each([
    ['JPEG', Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]), 'image/jpeg'],
    ['PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 'image/png'],
    ['WebP', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 'image/webp'],
    ['HEIC (iPhone)', ftyp('heic', 'mif1', 'heic'), 'image/heif'],
    ['HEIF (mif1)', ftyp('mif1', 'heic'), 'image/heif'],
    ['MP4 (Android)', ftyp('isom', 'isom', 'mp42'), 'video/iso-bmff'],
    ['MP4 (mp42)', ftyp('mp42', 'mp41'), 'video/iso-bmff'],
    ['MOV (iPhone)', ftyp('qt', 'qt'), 'video/iso-bmff'],
  ])('detects %s', (_name, bytes, expected) => {
    expect(sniffFormat(bytes)).toBe(expected);
  });

  it.each([
    ['HTML disguised as JPEG', Buffer.from('<!DOCTYPE html><html>')],
    ['Windows executable', Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1')],
    ['ZIP', Buffer.from('PK\x03\x04', 'latin1')],
    ['PDF', Buffer.from('%PDF-1.7')],
    ['AVIF (not an allowed type)', ftyp('avif', 'mif1')],
    ['empty', Buffer.alloc(0)],
  ])('rejects %s', (_name, bytes) => {
    expect(sniffFormat(bytes)).toBeNull();
    for (const mime of ['image/jpeg', 'image/png', 'video/mp4', 'image/heic']) expect(formatMatchesDeclared(mime, sniffFormat(bytes))).toBe(false);
  });

  it('requires the declared type to match the content', () => {
    expect(formatMatchesDeclared('image/jpeg', 'image/jpeg')).toBe(true);
    expect(formatMatchesDeclared('image/jpeg', 'image/png')).toBe(false);
    expect(formatMatchesDeclared('image/png', 'image/jpeg')).toBe(false);
    expect(formatMatchesDeclared('image/heic', 'image/heif')).toBe(true);
    expect(formatMatchesDeclared('image/heif', 'image/heif')).toBe(true);
    expect(formatMatchesDeclared('video/mp4', 'image/heif')).toBe(false);
    expect(formatMatchesDeclared('image/heic', 'video/iso-bmff')).toBe(false);
    // MP4 and MOV share a container and are labelled inconsistently by devices.
    expect(formatMatchesDeclared('video/quicktime', 'video/iso-bmff')).toBe(true);
    expect(formatMatchesDeclared('video/mp4', 'video/iso-bmff')).toBe(true);
    expect(formatMatchesDeclared('text/plain', 'image/jpeg')).toBe(false);
  });
});

describe('readMp4DurationMs (mvhd, ranged reads)', () => {
  it('reads the duration with moov at the start (fast start)', async () => {
    const f = buildMp4({ durationMs: 12_500 });
    await expect(readMp4DurationMs(reader(f), f.length)).resolves.toBe(12_500);
  });

  it('reads the duration with moov at the end (phone recordings) without reading the payload', async () => {
    const f = buildMp4({ durationMs: 59_000, payloadBytes: 2_000_000, moovAtEnd: true, timescale: 600 });
    const reads: number[] = [];
    const tracking: RangeReader = async (o, l) => {
      reads.push(l);
      return f.subarray(o, o + l);
    };
    await expect(readMp4DurationMs(tracking, f.length)).resolves.toBe(59_000);
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(1000);
  });

  it('handles mvhd version 1 (64-bit duration)', async () => {
    const box = (type: string, body: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from(type, 'latin1'), body]).fill(0, 0, 0);
    const mvhd = Buffer.alloc(112);
    mvhd[0] = 1;
    mvhd.writeUInt32BE(90_000, 20);
    mvhd.writeBigUInt64BE(90_000n * 75n, 24);
    const withSize = (b: Buffer) => {
      b.writeUInt32BE(b.length, 0);
      return b;
    };
    const moov = withSize(box('moov', withSize(box('mvhd', mvhd))));
    const f = Buffer.concat([ftyp('mp42').subarray(0, 20).fill(0, 16), moov]);
    f.writeUInt32BE(20, 0);
    await expect(readMp4DurationMs(reader(f), f.length)).resolves.toBe(75_000);
  });

  it.each([
    ['random bytes', Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 256))],
    ['no moov box', Buffer.concat([ftyp('isom'), Buffer.from([0, 0, 0, 16]), Buffer.from('mdat'), Buffer.alloc(8)])],
    ['truncated', buildMp4({ durationMs: 1000 }).subarray(0, 30)],
  ])('refuses %s (MediaParseError, never a guess)', async (_n, f) => {
    await expect(readMp4DurationMs(reader(f), f.length)).rejects.toBeInstanceOf(MediaParseError);
  });

  it('refuses an unknown duration (0xFFFFFFFF)', async () => {
    const f = buildMp4({ durationMs: 1000 });
    const at = f.indexOf(Buffer.from('mvhd')) + 4 + 16;
    f.writeUInt32BE(0xffffffff, at);
    await expect(readMp4DurationMs(reader(f), f.length)).rejects.toThrow(/unknown duration/);
  });
});

describe('readMp4Info (resolution and frame rate from the container headers)', () => {
  const info = (f: Buffer) => readMp4Info(reader(f), f.length);

  it('reads width, height and fps of the video track', async () => {
    const f = buildMp4({ durationMs: 10_000, video: { width: 1920, height: 1080, fps: 30 }, moovAtEnd: true });
    await expect(info(f)).resolves.toEqual({ durationMs: 10_000, width: 1920, height: 1080, fps: 30, creationTimeQuickTimeSeconds: null });
  });

  it.each([
    ['25 fps', 25, 25],
    ['24 fps', 24, 24],
    ['60 fps', 60, 60],
    ['29.97 fps (NTSC)', 29.97, 29.97],
  ])('derives the frame rate for %s', async (_n, fps, expected) => {
    const f = buildMp4({ durationMs: 20_000, video: { width: 1280, height: 720, fps } });
    expect((await info(f)).fps).toBeCloseTo(expected, 2);
  });

  it('applies a 90°/270° track rotation (phones record landscape and rotate on playback)', async () => {
    for (const rotation of [90, 270] as const) {
      const f = buildMp4({ durationMs: 5000, video: { width: 1920, height: 1080, fps: 30, rotation } });
      expect(await info(f)).toMatchObject({ width: 1080, height: 1920 });
    }
    for (const rotation of [0, 180] as const) {
      const f = buildMp4({ durationMs: 5000, video: { width: 1920, height: 1080, fps: 30, rotation } });
      expect(await info(f)).toMatchObject({ width: 1920, height: 1080 });
    }
  });

  it('returns nulls (not guesses) when the file has no video track', async () => {
    expect(await info(buildMp4({ durationMs: 3000 }))).toEqual({ durationMs: 3000, width: null, height: null, fps: null, creationTimeQuickTimeSeconds: null });
  });

  it('keeps readMp4DurationMs working', async () => {
    const f = buildMp4({ durationMs: 7500, video: { width: 640, height: 360, fps: 30 } });
    await expect(readMp4DurationMs(reader(f), f.length)).resolves.toBe(7500);
  });

  it('is not fooled by a truncated track box', async () => {
    const f = buildMp4({ durationMs: 4000, video: { width: 640, height: 360, fps: 30 }, moovAtEnd: true });
    await expect(info(f.subarray(0, f.length - 20))).rejects.toBeInstanceOf(MediaParseError);
  });
});

describe('sanitizeFilename / extensionFor', () => {
  it('keeps only a safe base name', () => {
    expect(sanitizeFilename('IMG_2041.HEIC')).toBe('IMG_2041.HEIC');
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\x\\foto.jpg')).toBe('foto.jpg');
    expect(sanitizeFilename('kötü\u0000\u001fad.jpg')).toBe('kötüad.jpg');
    expect(sanitizeFilename('...gizli')).toBe('gizli');
    expect(sanitizeFilename('   ')).toBeNull();
    expect(sanitizeFilename(undefined)).toBeNull();
    expect([...sanitizeFilename('ş'.repeat(300))!].length).toBe(200);
  });

  it('derives download extensions from the verified MIME type only', () => {
    expect(extensionFor('image/jpeg')).toBe('jpg');
    expect(extensionFor('video/quicktime')).toBe('mov');
    expect(extensionFor('application/x-msdownload')).toBe('bin');
  });
});

/**
 * Reads duration, resolution and frame rate of an MP4/MOV (ISO base media file) WITHOUT decoding or downloading the
 * whole file: top-level box headers are walked with small ranged reads until `moov` is found, then
 *   - `mvhd` (movie header)  → timescale + duration
 *   - the first `vide` track: `tkhd` → width/height (with the rotation matrix applied), `mdhd` + `stts` → frame rate
 * No ffmpeg, no native code (ADR-0011, ADR-0014). These are the file's own header claims: they are not decoded or
 * cross-checked against the frames, so they are metadata, not proof.
 *
 * Works for `moov` at the start ("fast start") and at the end (typical for phone recordings).
 */

/** Reads `length` bytes at `offset` (may return fewer at EOF). */
export type RangeReader = (offset: number, length: number) => Promise<Buffer>;

export class MediaParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaParseError';
  }
}

const MAX_TOP_LEVEL_BOXES = 1000;
const MAX_MOOV_SCAN_BYTES = 64 * 1024 * 1024;

interface BoxHeader {
  type: string;
  size: number; // total size incl. header
  headerSize: number;
}

function parseHeader(buf: Buffer, at: number, remaining: number): BoxHeader {
  if (buf.length < at + 8) throw new MediaParseError('truncated box header');
  let size = buf.readUInt32BE(at);
  const type = buf.toString('latin1', at + 4, at + 8);
  let headerSize = 8;
  if (size === 1) {
    if (buf.length < at + 16) throw new MediaParseError('truncated large box header');
    const big = buf.readBigUInt64BE(at + 8);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new MediaParseError('box too large');
    size = Number(big);
    headerSize = 16;
  } else if (size === 0) {
    size = remaining; // box extends to the end of the file
  }
  if (size < headerSize) throw new MediaParseError(`invalid box size for '${type}'`);
  return { type, size, headerSize };
}

export interface Mp4Info {
  durationMs: number;
  /** Displayed size after applying the track rotation; null when there is no video track / no size. */
  width: number | null;
  height: number | null;
  /** Average frames per second of the video track (3 decimals); null when it cannot be derived. */
  fps: number | null;
  /**
   * `mvhd.creation_time` as the raw QuickTime value (seconds since 1904-01-01 UTC); null when it is 0 ("not set") or unreadable.
   * Convert with `mp4FileTime()` (file-time.ts). It is a header claim of the file, not proof.
   */
  creationTimeQuickTimeSeconds: number | null;
}

/** Returns the duration in milliseconds. */
export async function readMp4DurationMs(read: RangeReader, fileSize: number): Promise<number> {
  return (await readMp4Info(read, fileSize)).durationMs;
}

export async function readMp4Info(read: RangeReader, fileSize: number): Promise<Mp4Info> {
  let offset = 0;
  for (let i = 0; i < MAX_TOP_LEVEL_BOXES && offset + 8 <= fileSize; i++) {
    const head = await read(offset, 16);
    const box = parseHeader(head, 0, fileSize - offset);
    if (offset + box.size > fileSize) throw new MediaParseError(`box '${box.type}' exceeds file size`);
    if (box.type === 'moov') {
      const len = box.size - box.headerSize;
      if (len > MAX_MOOV_SCAN_BYTES) throw new MediaParseError('moov box too large');
      const moov = await read(offset + box.headerSize, len);
      return infoFromMoov(moov);
    }
    offset += box.size;
  }
  throw new MediaParseError('no moov box found');
}

interface Range {
  start: number;
  end: number;
}

/** Payload ranges of the direct children of `parent` that have the given type. */
function childBoxes(buf: Buffer, parent: Range, type: string): Range[] {
  const out: Range[] = [];
  let at = parent.start;
  while (at + 8 <= parent.end) {
    const box = parseHeader(buf, at, parent.end - at);
    if (at + box.size > parent.end) throw new MediaParseError(`box '${box.type}' exceeds its parent`);
    if (box.type === type) out.push({ start: at + box.headerSize, end: at + box.size });
    at += box.size;
  }
  return out;
}
const firstChild = (buf: Buffer, parent: Range, type: string): Range | undefined => childBoxes(buf, parent, type)[0];

const MAX_STTS_ENTRIES = 200_000;

function infoFromMoov(moov: Buffer): Mp4Info {
  const root: Range = { start: 0, end: moov.length };
  const mvhd = firstChild(moov, root, 'mvhd');
  if (!mvhd) throw new MediaParseError('no mvhd box in moov');
  const durationMs = movieDurationMs(moov, mvhd);
  const creationTimeQuickTimeSeconds = movieCreationTime(moov, mvhd);

  for (const trak of childBoxes(moov, root, 'trak')) {
    const mdia = firstChild(moov, trak, 'mdia');
    const hdlr = mdia && firstChild(moov, mdia, 'hdlr');
    if (!mdia || !hdlr || hdlr.start + 12 > hdlr.end || moov.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide') continue;
    const tkhd = firstChild(moov, trak, 'tkhd');
    const size = tkhd ? trackSize(moov, tkhd) : { width: null, height: null };
    return { durationMs, ...size, fps: trackFps(moov, mdia), creationTimeQuickTimeSeconds };
  }
  return { durationMs, width: null, height: null, fps: null, creationTimeQuickTimeSeconds };
}

function movieDurationMs(moov: Buffer, mvhd: Range): number {
  const p = mvhd.start;
  if (mvhd.end < p + 4) throw new MediaParseError('truncated mvhd');
  let timescale: number;
  let duration: number;
  if (moov[p] === 1) {
    if (mvhd.end < p + 32) throw new MediaParseError('truncated mvhd v1');
    timescale = moov.readUInt32BE(p + 20);
    duration = Number(moov.readBigUInt64BE(p + 24));
  } else {
    if (mvhd.end < p + 20) throw new MediaParseError('truncated mvhd v0');
    timescale = moov.readUInt32BE(p + 12);
    duration = moov.readUInt32BE(p + 16);
  }
  if (timescale === 0) throw new MediaParseError('mvhd timescale is zero');
  // 0xFFFFFFFF (v0) / all-ones (v1) = "unknown duration" → refuse rather than guess.
  if (duration === 0xffffffff || !Number.isFinite(duration)) throw new MediaParseError('unknown duration');
  return Math.round((duration / timescale) * 1000);
}

/** `mvhd.creation_time` (v0: uint32, v1: uint64 at payload offset 4). 0 = not set. Never throws: duration was already validated. */
function movieCreationTime(moov: Buffer, mvhd: Range): number | null {
  const p = mvhd.start;
  const v1 = moov[p] === 1;
  if (mvhd.end < p + (v1 ? 12 : 8)) return null;
  const raw = v1 ? moov.readBigUInt64BE(p + 4) : BigInt(moov.readUInt32BE(p + 4));
  if (raw === 0n || raw > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(raw);
}

/** tkhd: width/height are 16.16 fixed point; a 90°/270° rotation matrix swaps them (phones record landscape + rotation). */
function trackSize(buf: Buffer, tkhd: Range): { width: number | null; height: number | null } {
  const p = tkhd.start;
  const v1 = buf[p] === 1;
  const matrix = p + (v1 ? 52 : 40);
  const sizeAt = p + (v1 ? 88 : 76);
  if (tkhd.end < sizeAt + 8) return { width: null, height: null };
  let width = Math.round(buf.readUInt32BE(sizeAt) / 65536);
  let height = Math.round(buf.readUInt32BE(sizeAt + 4) / 65536);
  const a = buf.readInt32BE(matrix);
  const b = buf.readInt32BE(matrix + 4);
  if (Math.abs(a) < 0x1000 && Math.abs(b) > 0x8000) [width, height] = [height, width];
  return { width: width > 0 ? width : null, height: height > 0 ? height : null };
}

/** Average frame rate = samples / seconds, from the sample-to-time table (`stts`) of the track. */
function trackFps(buf: Buffer, mdia: Range): number | null {
  const mdhd = firstChild(buf, mdia, 'mdhd');
  const minf = firstChild(buf, mdia, 'minf');
  const stbl = minf && firstChild(buf, minf, 'stbl');
  const stts = stbl && firstChild(buf, stbl, 'stts');
  if (!mdhd || !stts || stts.end < stts.start + 8) return null;
  const timescale = buf.readUInt32BE(mdhd.start + (buf[mdhd.start] === 1 ? 20 : 12));
  const entries = Math.min(buf.readUInt32BE(stts.start + 4), MAX_STTS_ENTRIES, Math.floor((stts.end - stts.start - 8) / 8));
  let samples = 0;
  let ticks = 0;
  for (let i = 0; i < entries; i++) {
    const at = stts.start + 8 + i * 8;
    const count = buf.readUInt32BE(at);
    samples += count;
    ticks += count * buf.readUInt32BE(at + 4);
  }
  if (timescale === 0 || ticks === 0 || samples === 0) return null;
  return Math.round((samples / (ticks / timescale)) * 1000) / 1000;
}

/** Test/fixture helper: builds a minimal valid MP4/MOV container with the given duration (and optionally a video track). */
export function buildMp4(opts: {
  durationMs: number;
  payloadBytes?: number;
  moovAtEnd?: boolean;
  brand?: string;
  timescale?: number;
  /** `mvhd.creation_time` to write (seconds since 1904-01-01 UTC); omitted/0 = "not set". */
  creationTimeQuickTimeSeconds?: number;
  /** Adds a `vide` track with this size/frame rate; `rotation` is the track's display rotation in degrees. */
  video?: { width: number; height: number; fps: number; rotation?: 0 | 90 | 180 | 270 };
}): Buffer {
  const box = (type: string, ...bodies: Buffer[]) => {
    const body = Buffer.concat(bodies);
    const h = Buffer.alloc(8);
    h.writeUInt32BE(8 + body.length, 0);
    h.write(type, 4, 'latin1');
    return Buffer.concat([h, body]);
  };
  const brand = (opts.brand ?? 'isom').padEnd(4, ' ');
  const ftyp = box('ftyp', Buffer.from(brand, 'latin1'), Buffer.from([0, 0, 2, 0]), Buffer.from(`${brand}mp41`, 'latin1'));
  const timescale = opts.timescale ?? 1000;
  const mvhdBody = Buffer.alloc(100);
  mvhdBody.writeUInt32BE(opts.creationTimeQuickTimeSeconds ?? 0, 4);
  mvhdBody.writeUInt32BE(timescale, 12);
  mvhdBody.writeUInt32BE(Math.round((opts.durationMs / 1000) * timescale), 16);
  const children = [box('mvhd', mvhdBody)];

  if (opts.video) {
    const { width, height, fps, rotation = 0 } = opts.video;
    const tkhd = Buffer.alloc(84);
    const m = 40; // matrix (v0)
    const fixed = (n: number) => Math.round(n * 65536);
    const [a, b, c, d] = { 0: [1, 0, 0, 1], 90: [0, 1, -1, 0], 180: [-1, 0, 0, -1], 270: [0, -1, 1, 0] }[rotation];
    tkhd.writeInt32BE(fixed(a!), m);
    tkhd.writeInt32BE(fixed(b!), m + 4);
    tkhd.writeInt32BE(fixed(c!), m + 12);
    tkhd.writeInt32BE(fixed(d!), m + 16);
    tkhd.writeInt32BE(0x40000000, m + 32); // w = 1.0 (2.30 fixed)
    tkhd.writeUInt32BE(fixed(width), 76);
    tkhd.writeUInt32BE(fixed(height), 80);
    const mdhd = Buffer.alloc(24);
    const mediaScale = 30000;
    mdhd.writeUInt32BE(mediaScale, 12);
    const delta = Math.round(mediaScale / fps);
    const samples = Math.max(1, Math.round((opts.durationMs / 1000) * fps));
    mdhd.writeUInt32BE(samples * delta, 16);
    const hdlr = Buffer.concat([Buffer.alloc(8), Buffer.from('vide', 'latin1'), Buffer.alloc(13)]);
    const stts = Buffer.alloc(16);
    stts.writeUInt32BE(1, 4);
    stts.writeUInt32BE(samples, 8);
    stts.writeUInt32BE(delta, 12);
    children.push(box('trak', box('tkhd', tkhd), box('mdia', box('mdhd', mdhd), box('hdlr', hdlr), box('minf', box('stbl', box('stts', stts))))));
  }

  const moov = box('moov', ...children);
  const payload = Buffer.alloc(opts.payloadBytes ?? 1024);
  for (let i = 0; i < payload.length; i += 4096) payload[i] = (i / 4096) & 0xff;
  const mdat = box('mdat', payload);
  return opts.moovAtEnd ? Buffer.concat([ftyp, mdat, moov]) : Buffer.concat([ftyp, moov, mdat]);
}

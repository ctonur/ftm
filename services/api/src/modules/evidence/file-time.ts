/**
 * Capture time CLAIMED BY THE FILE ITSELF (EXIF for JPEG, `mvhd.creation_time` for MP4/MOV), read on the server from the
 * verified original (gps-and-time §6.4, TG-0031). Pure functions + ranged reads, no native code, no new dependency.
 *
 * Rules (§6.4):
 *   - Only Exif `DateTimeOriginal` (0x9003) counts. `DateTime` (0x0132, file modification time) and `DateTimeDigitized`
 *     are NEVER used as a fallback: no DateTimeOriginal → source `none`.
 *   - `OffsetTimeOriginal` (0x9011) present → UTC = local − offset, offset stored (minutes). Absent → the wall-clock value is
 *     treated as UTC and the offset stays null (it may really be local time: consumers must allow ±14 h uncertainty).
 *   - `mvhd.creation_time`: seconds since 1904-01-01 UTC; 0 means "not set" → `none`; offset is always null.
 *   - Unreadable / corrupt metadata never rejects the evidence: the result is `none` (callers may log the error CODE only,
 *     never the raw metadata).
 *   - `null` result = not inspected (unsupported format such as PNG/WebP/HEIC), which is different from `none`.
 *
 * The file's claim is NOT proof of when the scene happened; it is stored next to the device-reported time for comparison.
 *
 * Tag numbers (Exif IFD pointer 0x8769, DateTimeOriginal 0x9003, OffsetTimeOriginal 0x9011, SubSecTimeOriginal 0x9291) are
 * cross-checked in file-time.spec.ts against an unrelated encoder (libvips via sharp writes the tags by NAME and this reader
 * parses them back). The MP4 `mvhd` layout follows ISO 14496-12 and is covered by fixture tests only.
 */
import type { RangeReader } from './mp4-duration.js';

export type MetadataTimeSource = 'exif_original' | 'quicktime_mvhd' | 'none';

export interface FileTime {
  /** UTC instant; null when `source` is `none`. */
  capturedAt: Date | null;
  /** Offset written in the file, in minutes (−840…840); null when absent or for `quicktime_mvhd`. */
  utcOffsetMinutes: number | null;
  source: MetadataTimeSource;
}

export const NO_FILE_TIME: FileTime = Object.freeze({ capturedAt: null, utcOffsetMinutes: null, source: 'none' });

// ------------------------------------------------------------------------------------------------------------ constants

const TAG_EXIF_IFD_POINTER = 0x8769;
const TAG_DATE_TIME_ORIGINAL = 0x9003;
const TAG_OFFSET_TIME_ORIGINAL = 0x9011;
const TAG_SUBSEC_TIME_ORIGINAL = 0x9291;
const TYPE_ASCII = 2;
const TYPE_LONG = 4;

const MAX_JPEG_SEGMENTS = 64;
const MAX_IFD_ENTRIES = 512;
/** Seconds between 1904-01-01T00:00:00Z (QuickTime epoch) and 1970-01-01T00:00:00Z (Unix epoch). */
const QUICKTIME_EPOCH_OFFSET_S = 2_082_844_800;
const MAX_OFFSET_MINUTES = 840;

// ------------------------------------------------------------------------------------------------------------- JPEG

/**
 * Reads the Exif capture time of a JPEG by walking marker segments with small ranged reads (the Exif APP1 segment is
 * at the start of the file, at most 64 KiB). Returns `none` for malformed data, never throws.
 */
export async function readJpegFileTime(read: RangeReader, fileSize: number): Promise<FileTime> {
  try {
    let offset = 2; // after SOI
    for (let i = 0; i < MAX_JPEG_SEGMENTS && offset + 4 <= fileSize; i++) {
      const head = await read(offset, 4);
      if (head.length < 4 || head[0] !== 0xff) return NO_FILE_TIME;
      const marker = head[1]!;
      if (marker === 0xff) { // fill byte
        offset += 1;
        continue;
      }
      // Standalone markers (no length) and start-of-scan / end-of-image: no EXIF can follow.
      if (marker === 0xda || marker === 0xd9) return NO_FILE_TIME;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        offset += 2;
        continue;
      }
      const length = head.readUInt16BE(2);
      if (length < 2) return NO_FILE_TIME;
      if (marker === 0xe1 && length >= 2 + 6) {
        const payload = await read(offset + 4, length - 2);
        if (payload.length >= 6 && payload.toString('latin1', 0, 6) === 'Exif\0\0') {
          return exifFileTime(payload.subarray(6));
        }
      }
      offset += 2 + length;
    }
  } catch {
    // fall through: unreadable metadata is not a reason to reject the evidence
  }
  return NO_FILE_TIME;
}

/** In-memory variant (small buffers, tests). */
export function jpegFileTimeFromBuffer(buf: Buffer): Promise<FileTime> {
  return readJpegFileTime(async (o, l) => buf.subarray(o, o + l), buf.length);
}

function exifFileTime(tiff: Buffer): FileTime {
  if (tiff.length < 8) return NO_FILE_TIME;
  const bom = tiff.toString('latin1', 0, 2);
  const le = bom === 'II';
  if (!le && bom !== 'MM') return NO_FILE_TIME;
  const u16 = (o: number): number => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number): number => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  if (u16(2) !== 42) return NO_FILE_TIME;

  /** Entries of the IFD at `ifdOffset`: tag → (type, count, value-field offset). */
  const readIfd = (ifdOffset: number): Map<number, { type: number; count: number; valueAt: number }> => {
    const out = new Map<number, { type: number; count: number; valueAt: number }>();
    if (ifdOffset < 8 || ifdOffset + 2 > tiff.length) return out;
    const n = Math.min(u16(ifdOffset), MAX_IFD_ENTRIES);
    for (let i = 0; i < n; i++) {
      const at = ifdOffset + 2 + i * 12;
      if (at + 12 > tiff.length) break;
      out.set(u16(at), { type: u16(at + 2), count: u32(at + 4), valueAt: at + 8 });
    }
    return out;
  };

  /** ASCII value without the terminating NUL; undefined when out of bounds or not ASCII. */
  const ascii = (e: { type: number; count: number; valueAt: number } | undefined): string | undefined => {
    if (!e || e.type !== TYPE_ASCII || e.count < 1 || e.count > 64) return undefined;
    const start = e.count <= 4 ? e.valueAt : u32(e.valueAt);
    if (start + e.count > tiff.length) return undefined;
    return tiff.toString('latin1', start, start + e.count).replace(/\0.*$/s, '');
  };

  const ifd0 = readIfd(u32(4));
  const pointer = ifd0.get(TAG_EXIF_IFD_POINTER);
  if (!pointer || pointer.type !== TYPE_LONG) return NO_FILE_TIME;
  const exif = readIfd(u32(pointer.valueAt));

  const local = parseExifDateTime(ascii(exif.get(TAG_DATE_TIME_ORIGINAL)));
  if (!local) return NO_FILE_TIME;
  const offsetMinutes = parseExifOffset(ascii(exif.get(TAG_OFFSET_TIME_ORIGINAL)));
  const millis = parseSubSec(ascii(exif.get(TAG_SUBSEC_TIME_ORIGINAL)));

  const utcMs = local.getTime() + millis - (offsetMinutes ?? 0) * 60_000;
  const capturedAt = new Date(utcMs);
  if (Number.isNaN(capturedAt.getTime())) return NO_FILE_TIME;
  return { capturedAt, utcOffsetMinutes: offsetMinutes, source: 'exif_original' };
}

/** `YYYY:MM:DD HH:MM:SS` → the wall-clock value as a UTC `Date` (no offset applied). Blank/placeholder values → undefined. */
export function parseExifDateTime(text: string | undefined): Date | undefined {
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(text ?? '');
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return undefined;
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  // Reject overflowing days (e.g. 02:31) that Date.UTC would silently roll over.
  return date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? date : undefined;
}

/** `±HH:MM` → minutes. Anything else (blank "   :  ", out of range) → null (offset unknown). */
export function parseExifOffset(text: string | undefined): number | null {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(text ?? '');
  if (!m) return null;
  const minutes = Number(m[2]) * 60 + Number(m[3]);
  if (Number(m[3]) > 59 || minutes > MAX_OFFSET_MINUTES) return null;
  return m[1] === '-' ? -minutes : minutes;
}

/** `SubSecTimeOriginal` digits are a decimal fraction of a second; DB precision is milliseconds. */
function parseSubSec(text: string | undefined): number {
  const m = /^(\d{1,9})/.exec((text ?? '').trim());
  return m ? Number(m[1]!.padEnd(3, '0').slice(0, 3)) : 0;
}

// ------------------------------------------------------------------------------------------------------------- MP4

/**
 * `mvhd.creation_time` (seconds since 1904-01-01 UTC) → file time. `null`/0 means "not set" → `none`. The spec says UTC,
 * but some devices write local time, hence the offset is never filled.
 */
export function mp4FileTime(creationTimeQuickTimeSeconds: number | null): FileTime {
  if (creationTimeQuickTimeSeconds === null || creationTimeQuickTimeSeconds === 0) return NO_FILE_TIME;
  const ms = (creationTimeQuickTimeSeconds - QUICKTIME_EPOCH_OFFSET_S) * 1000;
  const date = new Date(ms);
  if (!Number.isFinite(ms) || Number.isNaN(date.getTime()) || date.getUTCFullYear() > 9999) return NO_FILE_TIME;
  return { capturedAt: date, utcOffsetMinutes: null, source: 'quicktime_mvhd' };
}

// ----------------------------------------------------------------------------------------------------- test fixtures

/**
 * Test/fixture helper: minimal JPEG (SOI, Exif APP1, EOI) whose Exif IFD holds `DateTimeOriginal` and optionally
 * `OffsetTimeOriginal` / `SubSecTimeOriginal`. IFD0 additionally carries `DateTime` (0x0132) with `fileModified` to prove it
 * is never used. Pass `dateTimeOriginal: null` to omit the tag.
 */
export function buildJpegWithExif(opts: {
  dateTimeOriginal: string | null;
  offsetTimeOriginal?: string;
  subSecTimeOriginal?: string;
  fileModified?: string;
  bigEndian?: boolean;
}): Buffer {
  const be = opts.bigEndian === true;
  const w16 = (n: number) => {
    const b = Buffer.alloc(2);
    if (be) b.writeUInt16BE(n);
    else b.writeUInt16LE(n);
    return b;
  };
  const w32 = (n: number) => {
    const b = Buffer.alloc(4);
    if (be) b.writeUInt32BE(n);
    else b.writeUInt32LE(n);
    return b;
  };
  const asciiBytes = (s: string) => Buffer.concat([Buffer.from(s, 'latin1'), Buffer.from([0])]);

  type Entry = { tag: number; type: number; value: Buffer; count: number };
  const ifd0Entries: Entry[] = [];
  if (opts.fileModified) ifd0Entries.push({ tag: 0x0132, type: TYPE_ASCII, value: asciiBytes(opts.fileModified), count: opts.fileModified.length + 1 });
  const exifEntries: Entry[] = [];
  const add = (tag: number, s: string | null | undefined) => {
    if (s !== null && s !== undefined) exifEntries.push({ tag, type: TYPE_ASCII, value: asciiBytes(s), count: s.length + 1 });
  };
  add(TAG_DATE_TIME_ORIGINAL, opts.dateTimeOriginal);
  add(TAG_OFFSET_TIME_ORIGINAL, opts.offsetTimeOriginal);
  add(TAG_SUBSEC_TIME_ORIGINAL, opts.subSecTimeOriginal);

  // Layout: header(8) | IFD0 | IFD0 data | Exif IFD | Exif data
  const ifdSize = (n: number) => 2 + n * 12 + 4;
  const ifd0Count = ifd0Entries.length + 1; // + Exif pointer
  const ifd0Start = 8;
  let dataCursor = ifd0Start + ifdSize(ifd0Count);
  const ifd0Data: Buffer[] = [];
  const entryBytes = (e: Entry): Buffer => {
    let valueField = Buffer.alloc(4);
    if (e.value.length <= 4) e.value.copy(valueField);
    else {
      valueField = w32(dataCursor);
      ifd0Data.push(e.value);
      dataCursor += e.value.length;
    }
    return Buffer.concat([w16(e.tag), w16(e.type), w32(e.count), valueField]);
  };
  const ifd0Rows = ifd0Entries.map(entryBytes);
  const exifIfdStart = dataCursor;
  ifd0Rows.push(Buffer.concat([w16(TAG_EXIF_IFD_POINTER), w16(TYPE_LONG), w32(1), w32(exifIfdStart)]));
  const ifd0 = Buffer.concat([w16(ifd0Count), ...ifd0Rows, w32(0)]);

  dataCursor = exifIfdStart + ifdSize(exifEntries.length);
  const exifData: Buffer[] = [];
  const exifRows = exifEntries.map((e) => {
    let valueField = Buffer.alloc(4);
    if (e.value.length <= 4) e.value.copy(valueField);
    else {
      valueField = w32(dataCursor);
      exifData.push(e.value);
      dataCursor += e.value.length;
    }
    return Buffer.concat([w16(e.tag), w16(e.type), w32(e.count), valueField]);
  });
  const exifIfd = Buffer.concat([w16(exifEntries.length), ...exifRows, w32(0)]);

  const tiff = Buffer.concat([Buffer.from(be ? 'MM' : 'II', 'latin1'), w16(42), w32(ifd0Start), ifd0, ...ifd0Data, exifIfd, ...exifData]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xd9])]);
}

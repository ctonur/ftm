/**
 * Server-side content inspection of uploaded evidence (ADR-0011). Pure functions → unit-tested.
 *
 * The declared MIME type is only a claim made by the client. Before evidence is accepted, the first
 * bytes of the stored object must match the declared format ("magic bytes"), so e.g. an executable
 * or an HTML file renamed to .jpg is rejected.
 */

/** Bytes needed from the start of the object to classify it. */
export const SNIFF_BYTES = 64;

export type DetectedFormat = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heif' | 'video/iso-bmff';

const HEVC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const HEIF_BRANDS = new Set([...HEVC_BRANDS, 'mif1', 'msf1']);
// Image-only ISO-BMFF brands that must never be accepted as a video.
const NON_VIDEO_BRANDS = new Set([...HEIF_BRANDS, 'avif', 'avis', 'crx ', 'jp2 ', 'jpx ']);

/** Classifies the leading bytes of a file. Returns null for anything unsupported/unknown. */
export function sniffFormat(head: Uint8Array): DetectedFormat | null {
  const b = Buffer.from(head.buffer, head.byteOffset, head.byteLength);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';

  // ISO base media file format (MP4, MOV, HEIF): [size][type] boxes.
  if (b.length >= 12) {
    const type = b.toString('latin1', 4, 8);
    if (type === 'ftyp') {
      const size = b.readUInt32BE(0);
      const end = Math.min(b.length, size >= 16 ? size : b.length);
      const brands = [b.toString('latin1', 8, 12)];
      for (let o = 16; o + 4 <= end; o += 4) brands.push(b.toString('latin1', o, o + 4));
      const major = brands[0]!;
      // The major brand decides; generic image brands (mif1/msf1) only count with an HEVC brand.
      if (HEIF_BRANDS.has(major) && (HEVC_BRANDS.has(major) || brands.some((x) => HEVC_BRANDS.has(x)))) return 'image/heif';
      if (NON_VIDEO_BRANDS.has(major)) return null; // AVIF, JPEG 2000, raw camera formats, …
      return 'video/iso-bmff';
    }
    // Older QuickTime files may start directly with these atoms (no ftyp).
    if (['moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(type) && b.readUInt32BE(0) >= 8) return 'video/iso-bmff';
  }
  return null;
}

/** Does the detected container match the MIME type the client declared? */
export function formatMatchesDeclared(declared: string, detected: DetectedFormat | null): boolean {
  if (!detected) return false;
  switch (declared) {
    case 'image/jpeg':
    case 'image/png':
    case 'image/webp':
      return detected === declared;
    case 'image/heic':
    case 'image/heif':
      return detected === 'image/heif';
    case 'video/mp4':
    case 'video/quicktime':
      // MP4 and MOV share the ISO-BMFF container; devices label them inconsistently.
      return detected === 'video/iso-bmff';
    default:
      return false;
  }
}

/** Removes path components, control characters and excess length from a device-supplied file name. */
export function sanitizeFilename(name: string | undefined | null): string | null {
  if (!name) return null;
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().normalize('NFC');
  if (!cleaned) return null;
  return [...cleaned].slice(0, 200).join('');
}

/** File extension for download names (never derived from the client's file name). */
export function extensionFor(mimeType: string): string {
  return (
    {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/heic': 'heic',
      'image/heif': 'heif',
      'video/mp4': 'mp4',
      'video/quicktime': 'mov',
    }[mimeType] ?? 'bin'
  );
}

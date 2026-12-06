import * as ImagePicker from 'expo-image-picker';
import { isoWithOffset } from './time';
import type { PickedMedia } from './types';

/** Media types the API accepts (keep in sync with ALLOWED_MIME_TYPES in services/api). */
export const SUPPORTED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp', 'video/mp4', 'video/quicktime'] as const;

const EXT_TO_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
};
const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
};

export function extensionOf(uri: string): string {
  return /\.([a-z0-9]+)(?:\?|#|$)/i.exec(uri)?.[1]?.toLowerCase() ?? '';
}

export function mimeTypeFor(uri: string, declared?: string | null): string | null {
  const m = (declared ?? '').toLowerCase();
  if ((SUPPORTED_MIME_TYPES as readonly string[]).includes(m)) return m;
  return EXT_TO_MIME[extensionOf(uri)] ?? null;
}

export function fileExtensionFor(mimeType: string, uri: string): string {
  return MIME_TO_EXT[mimeType] ?? (extensionOf(uri) || 'bin');
}

/**
 * EXIF "YYYY:MM:DD HH:MM:SS" (+ optional OffsetTimeOriginal "+03:00") → ISO-8601.
 * Without an offset the time is interpreted in the device time zone, as cameras record local time.
 */
export function exifDateToIso(exif: Record<string, unknown> | null | undefined): string | null {
  if (!exif) return null;
  const raw = (exif.DateTimeOriginal ?? exif.DateTimeDigitized ?? exif.DateTime) as string | undefined;
  const m = typeof raw === 'string' ? /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw) : null;
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as [number, number, number, number, number, number, number];
  const offset = (exif.OffsetTimeOriginal ?? exif.OffsetTime) as string | undefined;
  if (typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset)) {
    const sign = offset.startsWith('-') ? -1 : 1;
    const [oh, om] = offset.slice(1).split(':').map(Number) as [number, number];
    const minutes = sign * (oh * 60 + om);
    const utc = Date.UTC(y, mo - 1, d, h, mi, s) - minutes * 60_000;
    return isoWithOffset(new Date(utc), minutes); // the camera's own time zone is kept
  }
  // No offset in the EXIF: the wall-clock time is assumed to be the device's local time.
  const local = new Date(y, mo - 1, d, h, mi, s);
  return Number.isNaN(local.getTime()) ? null : isoWithOffset(local);
}

export type GalleryResult =
  | { status: 'picked'; items: PickedMedia[]; rejected: number }
  | { status: 'cancelled' }
  | { status: 'denied'; canAskAgain: boolean };

/**
 * Opens the system gallery. Options are chosen so the ORIGINAL file is returned unchanged
 * (verified in expo-image-picker's native code):
 *  - quality 1          → Android RawImageExporter (byte copy); iOS returns raw JPEG data
 *  - Current representation → iOS keeps HEIC instead of transcoding to JPEG
 *  - Passthrough video  → no video re-compression
 *  - allowsEditing false → no cropping
 * Known limitation: iOS re-encodes PNG images (documented).
 */
export async function pickFromGallery(remaining: number): Promise<GalleryResult> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) return { status: 'denied', canAskAgain: perm.canAskAgain };

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: remaining > 1,
    selectionLimit: Math.max(1, remaining),
    orderedSelection: true,
    allowsEditing: false,
    quality: 1,
    exif: true,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
    videoExportPreset: ImagePicker.VideoExportPreset.Passthrough,
  });
  if (result.canceled) return { status: 'cancelled' };

  let rejected = 0;
  const items: PickedMedia[] = [];
  for (const a of result.assets.slice(0, remaining)) {
    const mimeType = mimeTypeFor(a.uri, a.mimeType);
    if (!mimeType || a.type === 'livePhoto' || a.type === 'pairedVideo') {
      rejected += 1;
      continue;
    }
    items.push({
      uri: a.uri,
      kind: mimeType.startsWith('video/') ? 'video' : 'photo',
      mimeType,
      source: 'gallery',
      capturedAt: exifDateToIso(a.exif),
      ...(a.duration ? { durationSeconds: Math.round((a.duration / 1000) * 10) / 10 } : {}),
      width: a.width,
      height: a.height,
      ...(a.fileName ? { fileName: a.fileName } : {}),
    });
  }
  rejected += Math.max(0, result.assets.length - remaining);
  return { status: 'picked', items, rejected };
}

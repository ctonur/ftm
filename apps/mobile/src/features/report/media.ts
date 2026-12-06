/**
 * Media type helpers for in-app camera captures. Evidence comes ONLY from the in-app camera
 * (CAPTURE-INTEGRITY ADR-013, TG-0025); there is deliberately no gallery/picker code path.
 * EXIF capture time is no longer read on the device (server-side only, Phase 6 decision 2).
 */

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

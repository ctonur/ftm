import { File, FileMode, Paths, UploadType } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { api } from '@/lib/api';
import { fileDraftStorage } from './draftStorage';
import { useDraftStore } from './draftStore';
import type { PutRange, SubmissionDeps, UploadResult } from './submission';
import { withStallWatchdog } from './stallWatchdog';

/** No progress for this long = the connection is considered dead and the transfer is aborted (then retried/resumed). */
const STALL_TIMEOUT_MS = 90_000;

/**
 * Real transport for the submission engine (Phase 5, ADR-0011).
 *
 * Bytes go DIRECTLY to object storage via short-lived presigned URLs (storage gateway). No
 * Authorization header is sent there – the signed URL is the only credential, and the gateway
 * refuses requests that carry one. expo-file-system's BINARY_CONTENT upload sends the file
 * "as-is", so the original bytes (EXIF included) arrive unchanged.
 *
 * Multipart: the requested byte range is copied into a temporary file in the cache directory and
 * uploaded the same way (native streaming + progress), then deleted.
 */
async function putBytes(fileUri: string, url: string, range: PutRange, onProgress: (sent: number) => void): Promise<UploadResult> {
  const whole = range.offset === 0 && range.length === range.fileSize;
  const source = whole ? new File(fileUri) : await copyRange(fileUri, range.offset, range.length);
  try {
    const res = await withStallWatchdog(
      ({ signal, onProgress: alive }) =>
        source.upload(url, {
          httpMethod: 'PUT',
          uploadType: UploadType.BINARY_CONTENT,
          headers: range.headers,
          signal,
          onProgress: ({ bytesSent }) => {
            alive();
            onProgress(bytesSent);
          },
        }),
      STALL_TIMEOUT_MS,
    );
    return { status: res.status, body: res.body };
  } finally {
    if (!whole) {
      try {
        source.delete();
      } catch {
        // cache files are cleaned by the OS eventually
      }
    }
  }
}

async function copyRange(fileUri: string, offset: number, length: number): Promise<File> {
  const handle = new File(fileUri).open(FileMode.ReadOnly);
  let bytes: Uint8Array;
  try {
    handle.offset = offset;
    bytes = await handle.readBytes(length);
  } finally {
    handle.close();
  }
  if (bytes.length !== length) throw new Error('Kanıt dosyası beklenenden kısa.');
  const part = new File(Paths.cache, `upload-part-${Crypto.randomUUID()}.bin`);
  part.create();
  await part.write(bytes);
  return part;
}

export const submissionDeps: SubmissionDeps = {
  api,
  putBytes,
  persist: (draftId, submission, evidence) => useDraftStore.getState().setSubmission(draftId, submission, evidence),
  fileExists: (uri) => fileDraftStorage.exists(uri),
  newIdempotencyKey: () => Crypto.randomUUID(),
  // Lost connection / 429 / 502-504: two automatic retries (1 s, 4 s) before the user is asked to continue manually.
  retryDelaysMs: [1_000, 4_000],
};

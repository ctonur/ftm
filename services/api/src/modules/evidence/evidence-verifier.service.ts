import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '../common/errors.js';
import { EvidenceStorageService, isPreconditionFailed } from './evidence-storage.service.js';
import { type FileTime, mp4FileTime, readJpegFileTime } from './file-time.js';
import { SNIFF_BYTES, formatMatchesDeclared, sniffFormat } from './media-inspection.js';
import { MediaParseError, readMp4Info } from './mp4-duration.js';

export interface VerificationInput {
  evidenceId: string;
  reportId: string;
  uploadId: string;
  stagingKey: string;
  evidenceKey: string;
  kind: 'PHOTO' | 'VIDEO';
  mimeType: string;
  declaredSize: number;
  declaredSha256: string;
  /** Category limit; null = no limit. */
  maxVideoSeconds: number | null;
}

export interface VerificationResult {
  sha256: string;
  sizeBytes: number;
  versionId: string | null;
  durationMs: number | null;
  /** Measured from the video container headers (null for photos – measured later – or when not available). */
  width: number | null;
  height: number | null;
  fps: number | null;
  /**
   * Capture time claimed by the file itself (EXIF DateTimeOriginal / mvhd creation_time), read from the verified bytes
   * (gps-and-time §6.4). `source: 'none'` = inspected, nothing usable; `null` = not inspected (PNG/WebP/HEIC).
   * Persisting it is the reports module's job (evidence.metadata_* columns, TG-0029).
   */
  fileTime: FileTime | null;
}

/** Tolerance for container rounding when comparing a measured duration with the category limit. */
const DURATION_TOLERANCE_MS = 500;

/** Rejection with a stable error code; the caller records it and tells the client. */
export class VerificationFailure extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status: HttpStatus,
    public readonly audit: Record<string, unknown>,
    /** False when the staging object is fine but the step failed transiently (keep it for a retry). */
    public readonly discardStaging = true,
  ) {
    super(message);
  }
}

/**
 * Verifies uploaded bytes in the STAGING bucket and, only if every check passes, copies them into the
 * evidence bucket (ADR-0011):
 *   1. object exists and its size equals the declared size
 *   2. SHA-256 of the stored bytes equals the hash computed on the device (chain of custody)
 *   3. leading bytes match the declared format (no renamed executables/HTML)
 *   4. videos: duration read from the container (mvhd) is within the category limit
 *      (the file-claimed capture time is read as a by-product and never rejects: gps-and-time §6.4)
 *   5. server-side copy pinned to the verified ETag (an overwrite after step 2 makes the copy fail)
 * The bytes are never modified: EXIF and all other metadata stay exactly as uploaded.
 */
@Injectable()
export class EvidenceVerifierService {
  constructor(private readonly storage: EvidenceStorageService) {}

  async verifyAndPromote(input: VerificationInput): Promise<VerificationResult> {
    const info = await this.storage.statStaging(input.stagingKey);
    if (!info) {
      throw new VerificationFailure(ErrorCode.UPLOAD_INCOMPLETE, 'No uploaded file was found for this upload.', HttpStatus.UNPROCESSABLE_ENTITY, {}, false);
    }
    if (info.size !== input.declaredSize) {
      throw integrity({ declaredSize: input.declaredSize, receivedSize: info.size, hashMatch: false });
    }

    // Hash exactly what is stored (single pass; keep the first bytes for format detection).
    const hash = createHash('sha256');
    let head = Buffer.alloc(0);
    let size = 0;
    for await (const chunk of await this.storage.getStaging(input.stagingKey)) {
      const buf = chunk as Buffer;
      if (head.length < SNIFF_BYTES) head = Buffer.concat([head, buf.subarray(0, SNIFF_BYTES - head.length)]);
      size += buf.length;
      hash.update(buf);
    }
    const sha256 = hash.digest('hex');
    if (size !== input.declaredSize || sha256 !== input.declaredSha256) {
      throw integrity({ declaredSize: input.declaredSize, receivedSize: size, hashMatch: sha256 === input.declaredSha256 });
    }

    const detected = sniffFormat(head);
    if (!formatMatchesDeclared(input.mimeType, detected)) {
      throw new VerificationFailure(
        ErrorCode.EVIDENCE_TYPE_MISMATCH,
        `File content does not match the declared type '${input.mimeType}'.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { declared: input.mimeType, detected },
      );
    }
    if (input.kind === 'VIDEO' && detected !== 'video/iso-bmff') {
      throw new VerificationFailure(ErrorCode.EVIDENCE_TYPE_MISMATCH, 'A video was expected.', HttpStatus.UNPROCESSABLE_ENTITY, { detected });
    }
    if (input.kind === 'PHOTO' && detected === 'video/iso-bmff') {
      throw new VerificationFailure(ErrorCode.EVIDENCE_TYPE_MISMATCH, 'A photo was expected.', HttpStatus.UNPROCESSABLE_ENTITY, { detected });
    }

    let durationMs: number | null = null;
    let fileTime: FileTime | null = null;
    let dims: { width: number | null; height: number | null; fps: number | null } = { width: null, height: null, fps: null };
    if (input.kind === 'VIDEO') {
      try {
        const mp4 = await readMp4Info((o, l) => this.storage.readStagingRange(input.stagingKey, o, l), size);
        durationMs = mp4.durationMs;
        dims = { width: mp4.width, height: mp4.height, fps: mp4.fps };
        fileTime = mp4FileTime(mp4.creationTimeQuickTimeSeconds);
      } catch (err) {
        if (!(err instanceof MediaParseError)) throw err;
        throw new VerificationFailure(
          ErrorCode.EVIDENCE_UNREADABLE,
          'The video container could not be read (duration unknown).',
          HttpStatus.UNPROCESSABLE_ENTITY,
          { reason: err.message },
        );
      }
      if (input.maxVideoSeconds !== null && durationMs > input.maxVideoSeconds * 1000 + DURATION_TOLERANCE_MS) {
        throw new VerificationFailure(
          ErrorCode.EVIDENCE_DURATION_EXCEEDED,
          `Video is longer than ${input.maxVideoSeconds} seconds.`,
          HttpStatus.UNPROCESSABLE_ENTITY,
          { durationMs, maxVideoSeconds: input.maxVideoSeconds },
        );
      }
    }

    // Same bytes whose SHA-256 just matched. Never throws: unreadable EXIF is `none`, not a rejection (§6.4 rule 5).
    if (detected === 'image/jpeg') fileTime = await readJpegFileTime((o, l) => this.storage.readStagingRange(input.stagingKey, o, l), size);

    try {
      const { versionId } = await this.storage.promoteToEvidence(input.stagingKey, input.evidenceKey, info.etag, input.mimeType, {
        'report-id': input.reportId,
        'evidence-id': input.evidenceId,
        'upload-id': input.uploadId,
        sha256,
      });
      return { sha256, sizeBytes: size, versionId, durationMs, ...dims, fileTime };
    } catch (err) {
      if (isPreconditionFailed(err)) {
        throw new VerificationFailure(
          ErrorCode.UPLOAD_CHANGED,
          'The uploaded file changed during verification. Please upload it again.',
          HttpStatus.CONFLICT,
          { reason: 'etag-mismatch' },
        );
      }
      throw err;
    }
  }
}

function integrity(audit: Record<string, unknown>): VerificationFailure {
  return new VerificationFailure(
    ErrorCode.EVIDENCE_INTEGRITY_FAILED,
    'Uploaded file does not match the declared size/SHA-256. The original file may have been modified.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    audit,
  );
}

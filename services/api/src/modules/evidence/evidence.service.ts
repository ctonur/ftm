import { Injectable } from '@nestjs/common';
import type { Evidence, Prisma } from '../../generated/prisma/client.js';
import { MediaKind } from '../../generated/prisma/enums.js';
import { parseInstant } from '../common/time.js';
import { uuidv7 } from '../common/uuid.js';
import { sanitizeFilename } from './media-inspection.js';

export interface EvidenceMetadataInput {
  kind: 'photo' | 'video';
  mimeType: string;
  sizeBytes: number;
  /** SHA-256 computed on the device from the original file. */
  sha256: string;
  capturedAt?: string;
  durationSeconds?: number;
  originalFilename?: string;
}

export interface EvidenceView {
  id: string;
  kind: 'photo' | 'video';
  status: 'pending_upload' | 'uploaded' | 'rejected';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  /** True once the server-computed hash of the stored bytes matched the device hash. */
  verified: boolean;
  capturedAt: string | null;
  /** UTC offset (minutes) of the capture time as reported by the device. */
  capturedUtcOffsetMinutes: number | null;
  uploadedAt: string | null;
  /** Measured by the server (video: container headers, photo: decoded header). */
  width: number | null;
  height: number | null;
  fps: number | null;
  createdAt: string;
  /** API-proxied PUT path (fallback) – only while pending. */
  uploadPath: string | null;
  /** POST here for a presigned direct upload – only while pending. */
  uploadsPath: string | null;
  originalFilename: string | null;
  /** Measured by the server from the video container. */
  durationSeconds: number | null;
  processingStatus: 'pending' | 'processing' | 'ready' | 'failed';
  thumbnailAvailable: boolean;
}

type Tx = Prisma.TransactionClient;
type EvidenceWithDerivatives = Evidence & { derivatives?: { kind: string }[] };

/**
 * Evidence metadata. The bytes never touch PostgreSQL: each record holds a server-generated object
 * key; records start as PENDING_UPLOAD and become UPLOADED only when the API has verified the stored
 * bytes against the device-computed SHA-256 (enforced again by a DB CHECK).
 */
@Injectable()
export class EvidenceService {
  async createPending(reportId: string, items: EvidenceMetadataInput[], tx: Tx): Promise<string[]> {
    if (items.length === 0) return [];
    const rows = items.map((item) => {
      const id = uuidv7();
      return {
        id,
        reportId,
        kind: item.kind === 'photo' ? MediaKind.PHOTO : MediaKind.VIDEO,
        storageKey: buildStorageKey(reportId, id),
        mimeType: item.mimeType,
        sizeBytes: BigInt(item.sizeBytes),
        sha256: item.sha256.toLowerCase(),
        ...capturedFields(item.capturedAt),
        originalFilename: sanitizeFilename(item.originalFilename),
      };
    });
    await tx.evidence.createMany({ data: rows });
    return rows.map((r) => r.id);
  }

  static toView(e: EvidenceWithDerivatives): EvidenceView {
    const pending = e.status === 'PENDING_UPLOAD';
    const base = `/api/v1/reports/${e.reportId}/evidence/${e.id}`;
    return {
      id: e.id,
      kind: e.kind === MediaKind.PHOTO ? 'photo' : 'video',
      status: e.status.toLowerCase() as EvidenceView['status'],
      mimeType: e.mimeType,
      sizeBytes: Number(e.sizeBytes),
      sha256: e.sha256,
      verified: e.status === 'UPLOADED' && e.serverSha256 === e.sha256,
      capturedAt: e.capturedAt?.toISOString() ?? null,
      capturedUtcOffsetMinutes: e.capturedUtcOffsetMin,
      uploadedAt: e.uploadedAt?.toISOString() ?? null,
      width: e.width,
      height: e.height,
      fps: e.fps === null ? null : Number(e.fps),
      createdAt: e.createdAt.toISOString(),
      uploadPath: pending ? `${base}/content` : null,
      uploadsPath: pending ? `${base}/uploads` : null,
      originalFilename: e.originalFilename,
      durationSeconds: e.durationMs === null ? null : e.durationMs / 1000,
      processingStatus: e.processingStatus.toLowerCase() as EvidenceView['processingStatus'],
      thumbnailAvailable: (e.derivatives ?? []).some((d) => d.kind === 'THUMBNAIL'),
    };
  }
}

/** Object key layout in the private evidence bucket. Contains no user-controlled input. */
export function buildStorageKey(reportId: string, evidenceId: string): string {
  return `reports/${reportId}/evidence/${evidenceId}`;
}

/** Staging key in the uploads bucket. One key per upload attempt; no user-controlled input. */
export function buildStagingKey(evidenceId: string, uploadId: string): string {
  return `uploads/${evidenceId}/${uploadId}`;
}

/** Device capture time → UTC instant + the offset the device wrote (null when none). */
function capturedFields(iso: string | undefined): { capturedAt: Date | null; capturedUtcOffsetMin: number | null } {
  if (!iso) return { capturedAt: null, capturedUtcOffsetMin: null };
  const parsed = parseInstant(iso);
  return parsed.valid ? { capturedAt: parsed.date, capturedUtcOffsetMin: parsed.offsetMinutes } : { capturedAt: null, capturedUtcOffsetMin: null };
}

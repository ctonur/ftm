import { createHash } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EvidenceStorageService } from './evidence-storage.service.js';

/** Formats the bundled libvips can decode. HEIC needs a patent-encumbered HEVC decoder → not here. */
export const THUMBNAIL_SOURCE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const THUMBNAIL_MAX_EDGE = 480;
/** Do not decode absurdly large images in the API process. */
const MAX_SOURCE_BYTES = 60 * 1024 * 1024;
const MAX_INPUT_PIXELS = 100_000_000;
/** A job that has not finished this long after verification is considered interrupted. */
const STUCK_AFTER_MS = 5 * 60_000;

export function thumbnailKey(reportId: string, evidenceId: string): string {
  return `reports/${reportId}/evidence/${evidenceId}/thumbnail.jpg`;
}

/**
 * Derived previews (ADR-0011). Generated AFTER the original is verified, from the stored original,
 * and written to the separate `derived` bucket – the original is never touched. Thumbnails are
 * re-encoded JPEGs WITHOUT metadata (sharp drops EXIF/GPS by default), so previews never leak the
 * location; the original keeps it for authorised review.
 *
 * Runs in-process after the response (no queue yet). `processing_status` tracks it; failures never
 * affect the evidence itself.
 */
@Injectable()
export class ThumbnailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ThumbnailService.name);
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: EvidenceStorageService,
    private readonly audit: AuditService,
    private readonly metrics: MetricsService,
    private readonly config: ConfigService,
  ) {}

  private timer?: NodeJS.Timeout;

  /**
   * Durability without a queue: `processing_status` in PostgreSQL IS the queue. Jobs run in-process right after
   * verification; if the process dies meanwhile, the row stays PENDING/PROCESSING and this sweep re-queues it.
   * (A separate worker container with attempt counters is the next step: docs/media/media-processing.md.)
   */
  onModuleInit(): void {
    const every = this.config.get<number>('MEDIA_SWEEP_INTERVAL_MS') ?? 60_000;
    if (every <= 0) return;
    setTimeout(() => void this.sweep().catch(() => undefined), 5_000).unref();
    this.timer = setInterval(() => void this.sweep().catch((err) => this.logger.warn({ err: (err as Error).message }, 'Sweep failed')), every);
    this.timer.unref();
  }

  /** Re-queues verified evidence whose derived-preview job was interrupted. Returns how many jobs were queued. */
  async sweep(stuckAfterMs = STUCK_AFTER_MS, limit = 20): Promise<number> {
    const rows = await this.prisma.evidence.findMany({
      where: { status: 'UPLOADED', processingStatus: { in: ['PENDING', 'PROCESSING'] }, uploadedAt: { lt: new Date(Date.now() - stuckAfterMs) } },
      select: { id: true },
      orderBy: { uploadedAt: 'asc' },
      take: limit,
    });
    for (const r of rows) {
      this.metrics.thumbnailJobs.inc({ result: 'recovered' });
      this.schedule(r.id);
    }
    if (rows.length > 0) this.logger.warn({ count: rows.length }, 'Re-queued interrupted derived-preview jobs');
    return rows.length;
  }

  /** Fire-and-forget; tracked so shutdown (and tests) can wait for completion. */
  schedule(evidenceId: string): void {
    const job = this.process(evidenceId)
      .catch((err) => this.logger.error({ err, evidenceId }, 'Thumbnail job crashed'))
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running]);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.idle();
  }

  async process(evidenceId: string): Promise<void> {
    const ev = await this.prisma.evidence.findUnique({ where: { id: evidenceId } });
    if (!ev || ev.status !== 'UPLOADED') return;

    if (!THUMBNAIL_SOURCE_TYPES.has(ev.mimeType) || Number(ev.sizeBytes) > MAX_SOURCE_BYTES) {
      // Videos/HEIC: no server-side preview yet (no ffmpeg/HEVC decoder on-prem by default).
      await this.prisma.evidence.update({ where: { id: ev.id }, data: { processingStatus: 'READY', processingError: null } });
      this.metrics.thumbnailJobs.inc({ result: 'skipped' });
      return;
    }

    try {
      const chunks: Buffer[] = [];
      for await (const c of await this.storage.getEvidence(ev.storageKey, ev.storageVersionId)) chunks.push(c as Buffer);
      const original = Buffer.concat(chunks);
      const meta = await sharp(original, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS }).metadata();
      // EXIF orientation 5–8 means the image is displayed rotated by 90°: report the DISPLAYED size.
      const rotated = (meta.orientation ?? 1) >= 5;
      const pixels = { width: (rotated ? meta.height : meta.width) ?? null, height: (rotated ? meta.width : meta.height) ?? null };
      const { data, info } = await sharp(original, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
        .rotate() // honour EXIF orientation before metadata is dropped
        .resize(THUMBNAIL_MAX_EDGE, THUMBNAIL_MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 78, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });

      const key = thumbnailKey(ev.reportId, ev.id);
      await this.storage.putDerived(key, data, 'image/jpeg');
      const sha256 = createHash('sha256').update(data).digest('hex');
      await this.prisma.$transaction(async (tx) => {
        await tx.evidenceDerivative.upsert({
          where: { evidenceId_kind: { evidenceId: ev.id, kind: 'THUMBNAIL' } },
          create: { evidenceId: ev.id, kind: 'THUMBNAIL', storageKey: key, mimeType: 'image/jpeg', sizeBytes: data.length, sha256, width: info.width, height: info.height },
          update: { sizeBytes: data.length, sha256, width: info.width, height: info.height },
        });
        await tx.evidence.update({ where: { id: ev.id }, data: { processingStatus: 'READY', processingError: null, ...pixels } });
        await this.audit.record(
          { action: AuditAction.EVIDENCE_THUMBNAIL_CREATED, entityType: 'evidence', entityId: ev.id, metadata: { reportId: ev.reportId, width: info.width, height: info.height } },
          tx,
        );
      });
      this.metrics.thumbnailJobs.inc({ result: 'ready' });
    } catch (err) {
      this.metrics.thumbnailJobs.inc({ result: 'failed' });
      this.logger.warn({ err: (err as Error).message, evidenceId }, 'Thumbnail generation failed');
      await this.prisma.evidence
        .update({ where: { id: ev.id }, data: { processingStatus: 'FAILED', processingError: 'thumbnail_failed' } })
        .catch(() => undefined);
    }
  }
}

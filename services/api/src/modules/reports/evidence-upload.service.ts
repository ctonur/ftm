import type { IncomingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Evidence, EvidenceUpload, Prisma } from '../../generated/prisma/client.js';
import { AppException, ErrorCode, NotFoundAppException } from '../common/errors.js';
import { uuidv7 } from '../common/uuid.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/auth.guard.js';
import { EvidenceStorageService, SizeLimitExceededError, isNotFound, type UploadedPart } from '../evidence/evidence-storage.service.js';
import { EvidenceVerifierService, VerificationFailure } from '../evidence/evidence-verifier.service.js';
import { EvidenceService, buildStagingKey, type EvidenceView } from '../evidence/evidence.service.js';
import { extensionFor } from '../evidence/media-inspection.js';
import { ThumbnailService } from '../evidence/thumbnail.service.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { EvidenceMetadataDto } from './dto/report-request.dto.js';
import { MAX_EVIDENCE_BYTES, isReviewer } from './report.constants.js';

/** Retries are expected; unlimited attempts would let one client fill the staging bucket. */
export const MAX_UPLOAD_ATTEMPTS_PER_EVIDENCE = 20;
/** A verification that crashed mid-way may be re-claimed after this. */
const STALE_CLAIM_MS = 15 * 60 * 1000;

const reportInclude = {
  evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { derivatives: { select: { kind: true } } } },
  categoryRef: true,
} satisfies Prisma.ReportInclude;
type ReportCtx = Prisma.ReportGetPayload<{ include: typeof reportInclude }>;
type EvidenceRow = ReportCtx['evidence'][number];

export interface UploadPartView {
  partNumber: number;
  sizeBytes: number;
  url?: string;
}

export interface UploadView {
  uploadId: string;
  evidenceId: string;
  mode: 'single' | 'multipart' | 'proxy';
  status: 'authorized' | 'verifying' | 'verified' | 'failed' | 'aborted' | 'expired';
  method: 'PUT';
  /** Single-PUT target (presigned, short-lived) – null for multipart or inactive uploads. */
  url: string | null;
  /** Headers the client should send with each PUT. */
  headers: Record<string, string>;
  partSize: number | null;
  partCount: number | null;
  /** Parts still to upload, each with a fresh presigned URL. */
  parts: UploadPartView[];
  /** Parts already stored (multipart resume). */
  uploadedParts: UploadPartView[];
  /** Upload reference lifetime (URLs for missing parts can be re-issued until then). */
  expiresAt: string;
  /** Lifetime of the URLs in this response. */
  urlExpiresAt: string | null;
  completePath: string;
  failureCode: string | null;
}

export interface DownloadView {
  url: string;
  expiresAt: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

/**
 * Media & evidence upload service (Phase 5, ADR-0011).
 *
 *   POST   …/evidence/{eid}/uploads                → upload reference + presigned PUT URL(s)
 *   (device PUTs bytes DIRECTLY to MinIO via the storage gateway – staging bucket)
 *   POST   …/evidence/{eid}/uploads/{uid}/complete → verify (size, SHA-256, format, duration),
 *                                                     copy into the evidence bucket, record metadata
 *   GET    …/evidence/{eid}/uploads/{uid}          → resume: uploaded parts + fresh URLs for the rest
 *   GET    …/evidence/{eid}/download-url           → short-lived presigned GET (audited)
 *
 * Devices never receive storage credentials – only URLs signed for one object, one method and a few
 * minutes, with a dedicated presign identity that cannot do anything else.
 */
@Injectable()
export class EvidenceUploadService {
  private readonly logger = new Logger(EvidenceUploadService.name);
  private readonly urlTtl: number;
  private readonly sessionTtl: number;
  private readonly downloadTtl: number;
  private readonly partSize: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly evidence: EvidenceService,
    private readonly storage: EvidenceStorageService,
    private readonly verifier: EvidenceVerifierService,
    private readonly thumbnails: ThumbnailService,
    private readonly audit: AuditService,
    private readonly metrics: MetricsService,
    config: ConfigService,
  ) {
    this.urlTtl = Number(config.get('UPLOAD_URL_TTL_SECONDS') ?? 900);
    this.sessionTtl = Number(config.get('UPLOAD_SESSION_TTL_SECONDS') ?? 86400);
    this.downloadTtl = Number(config.get('DOWNLOAD_URL_TTL_SECONDS') ?? 300);
    this.partSize = Number(config.get('UPLOAD_PART_SIZE_BYTES') ?? 16 * 1024 * 1024);
  }

  // ================================================================== evidence management (drafts)

  async addEvidence(reportId: string, dto: EvidenceMetadataDto, actor: Actor): Promise<EvidenceView> {
    const id = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM reports WHERE id = ${reportId}::uuid FOR UPDATE`; // serialise concurrent adds
      const report = await this.loadOwnDraft(reportId, actor, tx);
      const cat = report.categoryRef;
      const problems: { field: string; message: string }[] = [];
      if (report.evidence.length + 1 > cat.maxEvidence) problems.push({ field: 'evidence', message: `at most ${cat.maxEvidence} evidence items allowed for '${cat.code}'` });
      const kind = dto.kind === 'photo' ? 'PHOTO' : 'VIDEO';
      if (!cat.allowedMediaKinds.includes(kind)) problems.push({ field: 'kind', message: `${dto.kind} is not allowed for '${cat.code}'` });
      if (dto.kind === 'video' && cat.maxVideoSeconds !== null) {
        if (dto.durationSeconds === undefined) problems.push({ field: 'durationSeconds', message: 'durationSeconds is required for videos' });
        else if (dto.durationSeconds > cat.maxVideoSeconds) problems.push({ field: 'durationSeconds', message: `video must not be longer than ${cat.maxVideoSeconds} seconds` });
      }
      if (problems.length > 0) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, problems);
      if (report.evidence.some((e) => e.sha256 === dto.sha256.toLowerCase())) {
        throw new AppException(ErrorCode.DUPLICATE_EVIDENCE, 'This file is already attached to the report.', HttpStatus.CONFLICT);
      }
      const [evidenceId] = await this.evidence.createPending(reportId, [dto], tx);
      await tx.report.update({ where: { id: reportId }, data: { version: { increment: 1 } } });
      await this.audit.record(
        { action: AuditAction.EVIDENCE_ADDED, entityType: 'evidence', entityId: evidenceId!, actorId: actor.id, metadata: { reportId, kind: dto.kind, sizeBytes: dto.sizeBytes } },
        tx,
      );
      return evidenceId!;
    });
    return EvidenceService.toView(await this.prisma.evidence.findUniqueOrThrow({ where: { id }, include: { derivatives: { select: { kind: true } } } }));
  }

  async removeEvidence(reportId: string, evidenceId: string, actor: Actor): Promise<void> {
    const removed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM reports WHERE id = ${reportId}::uuid FOR UPDATE`;
      const report = await this.loadOwnDraft(reportId, actor, tx);
      const ev = requireEvidence(report, evidenceId);
      const uploads = await tx.evidenceUpload.findMany({ where: { evidenceId } });
      const derivatives = await tx.evidenceDerivative.findMany({ where: { evidenceId } });
      await tx.evidence.delete({ where: { id: evidenceId } }); // cascades upload/derivative rows
      await tx.report.update({ where: { id: reportId }, data: { version: { increment: 1 } } });
      await this.audit.record(
        { action: AuditAction.EVIDENCE_REMOVED, entityType: 'evidence', entityId: evidenceId, actorId: actor.id, metadata: { reportId, sha256: ev.sha256, wasUploaded: ev.status === 'UPLOADED' } },
        tx,
      );
      return { ev, uploads, derivatives };
    });
    await this.cleanupObjects(removed.ev, removed.uploads, removed.derivatives);
  }

  /** Best-effort storage cleanup for removed evidence / cancelled drafts (DB is the source of truth). */
  async cleanupObjects(ev: Pick<Evidence, 'status' | 'storageKey'>, uploads: EvidenceUpload[], derivatives: { storageKey: string }[]): Promise<void> {
    await Promise.all([
      ...uploads.map((u) => this.discardStaging(u)),
      ...derivatives.map((d) => this.storage.removeDerived(d.storageKey).catch(() => undefined)),
      ev.status === 'UPLOADED' ? this.storage.remove(ev.storageKey).catch(() => undefined) : Promise.resolve(),
    ]);
  }

  // ================================================================== presigned direct upload

  async authorize(reportId: string, evidenceId: string, actor: Actor): Promise<UploadView> {
    const report = await this.loadOwnDraft(reportId, actor, this.prisma);
    const ev = requireEvidence(report, evidenceId);
    if (ev.status === 'UPLOADED') {
      throw new AppException(ErrorCode.EVIDENCE_ALREADY_UPLOADED, 'This evidence is already uploaded and verified.', HttpStatus.CONFLICT);
    }
    const size = Number(ev.sizeBytes);
    const uploadId = uuidv7();
    const stagingKey = buildStagingKey(evidenceId, uploadId);
    const multipart = size > this.partSize;
    const partCount = multipart ? Math.ceil(size / this.partSize) : null;
    const s3UploadId = multipart ? await this.storage.initiateMultipart(stagingKey, ev.mimeType) : null;

    let superseded: EvidenceUpload[] = [];
    let upload: EvidenceUpload;
    try {
      upload = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM evidence WHERE id = ${evidenceId}::uuid FOR UPDATE`;
        const current = await tx.evidence.findUniqueOrThrow({ where: { id: evidenceId } });
        if (current.status === 'UPLOADED') {
          throw new AppException(ErrorCode.EVIDENCE_ALREADY_UPLOADED, 'This evidence is already uploaded and verified.', HttpStatus.CONFLICT);
        }
        const attempts = await tx.evidenceUpload.count({ where: { evidenceId } });
        if (attempts >= MAX_UPLOAD_ATTEMPTS_PER_EVIDENCE) {
          throw new AppException(ErrorCode.UPLOAD_LIMIT_REACHED, 'Too many upload attempts for this evidence.', HttpStatus.TOO_MANY_REQUESTS);
        }
        const active = await tx.evidenceUpload.findMany({ where: { evidenceId, status: { in: ['AUTHORIZED', 'VERIFYING'] } } });
        if (active.some((u) => u.status === 'VERIFYING' && !isStale(u))) {
          throw new AppException(ErrorCode.UPLOAD_IN_PROGRESS, 'An upload of this evidence is being verified.', HttpStatus.CONFLICT);
        }
        // A new authorization supersedes earlier ones (only one active upload per evidence).
        superseded = active;
        if (active.length > 0) {
          await tx.evidenceUpload.updateMany({ where: { id: { in: active.map((u) => u.id) } }, data: { status: 'ABORTED', failureCode: 'superseded' } });
        }
        const created = await tx.evidenceUpload.create({
          data: {
            id: uploadId,
            evidenceId,
            createdBy: actor.id,
            mode: multipart ? 'MULTIPART' : 'SINGLE',
            stagingKey,
            s3UploadId,
            partSize: multipart ? this.partSize : null,
            partCount,
            expiresAt: new Date(Date.now() + this.sessionTtl * 1000),
          },
        });
        await this.audit.record(
          {
            action: AuditAction.EVIDENCE_UPLOAD_AUTHORIZED,
            entityType: 'evidence',
            entityId: evidenceId,
            actorId: actor.id,
            metadata: { reportId, uploadId, mode: created.mode, partCount, attempt: attempts + 1 },
          },
          tx,
        );
        return created;
      });
    } catch (err) {
      if (s3UploadId) await this.storage.abortMultipart(stagingKey, s3UploadId).catch(() => undefined);
      throw err;
    }
    await Promise.all(superseded.map((u) => this.discardStaging(u)));
    this.metrics.uploadAuthorizations.inc({ mode: upload.mode.toLowerCase() });
    return this.toUploadView(upload, ev, []);
  }

  /** Resume support: current state, parts already stored and fresh URLs for the missing ones. */
  async getUpload(reportId: string, evidenceId: string, uploadId: string, actor: Actor): Promise<UploadView> {
    const report = await this.loadOwn(reportId, actor);
    const ev = requireEvidence(report, evidenceId);
    const upload = await this.requireUpload(evidenceId, uploadId);
    let uploaded: UploadedPart[] = [];
    if (upload.mode === 'MULTIPART' && upload.status === 'AUTHORIZED' && !isExpired(upload) && upload.s3UploadId) {
      uploaded = await this.storage.listParts(upload.stagingKey, upload.s3UploadId).catch((err) => {
        if (isNotFound(err)) return [];
        throw err;
      });
    }
    return this.toUploadView(upload, ev, uploaded, report.status !== 'DRAFT');
  }

  async abort(reportId: string, evidenceId: string, uploadId: string, actor: Actor): Promise<void> {
    await this.loadOwnDraft(reportId, actor, this.prisma);
    const upload = await this.requireUpload(evidenceId, uploadId);
    if (upload.status !== 'AUTHORIZED') return; // idempotent
    const { count } = await this.prisma.evidenceUpload.updateMany({ where: { id: uploadId, status: 'AUTHORIZED' }, data: { status: 'ABORTED', failureCode: 'client_aborted' } });
    if (count === 1) {
      await this.audit.record({ action: AuditAction.EVIDENCE_UPLOAD_ABORTED, entityType: 'evidence', entityId: evidenceId, actorId: actor.id, metadata: { reportId, uploadId } });
      await this.discardStaging(upload);
    }
  }

  /**
   * Verifies the uploaded bytes and records the evidence. Idempotent: completing again (or completing
   * an older upload of evidence that is already verified) returns the verified evidence.
   */
  async complete(reportId: string, evidenceId: string, uploadId: string, actor: Actor): Promise<EvidenceView> {
    const report = await this.loadOwn(reportId, actor);
    const ev = requireEvidence(report, evidenceId);
    const upload = await this.requireUpload(evidenceId, uploadId);
    if (ev.status === 'UPLOADED') return EvidenceService.toView(ev); // duplicate completion
    if (report.status !== 'DRAFT') throw notDraft();
    if (upload.mode === 'PROXY') throw new NotFoundAppException(ErrorCode.UPLOAD_NOT_FOUND, `Upload '${uploadId}' was not found.`);
    if (upload.status === 'AUTHORIZED' && isExpired(upload)) {
      await this.prisma.evidenceUpload.updateMany({ where: { id: uploadId, status: 'AUTHORIZED' }, data: { status: 'ABORTED', failureCode: 'expired' } });
      await this.discardStaging(upload);
      throw uploadGone('This upload has expired. Request a new upload authorization.', ErrorCode.UPLOAD_EXPIRED);
    }
    if (upload.status === 'FAILED' || upload.status === 'ABORTED') {
      throw uploadGone('This upload is no longer active. Request a new upload authorization.', ErrorCode.UPLOAD_EXPIRED);
    }

    const claimed = await this.claim(uploadId);
    if (!claimed) {
      const fresh = await this.prisma.evidence.findUniqueOrThrow({ where: { id: evidenceId }, include: { derivatives: { select: { kind: true } } } });
      if (fresh.status === 'UPLOADED') return EvidenceService.toView(fresh);
      throw new AppException(ErrorCode.UPLOAD_IN_PROGRESS, 'This upload is already being verified.', HttpStatus.CONFLICT);
    }

    if (upload.mode === 'MULTIPART') await this.assembleMultipart(upload, ev);
    return this.finalize(report, ev, upload, actor);
  }

  // ================================================================== API-proxied upload (fallback)

  /**
   * Phase 4 path, kept as a fallback when the storage gateway is unreachable for a device: the API
   * streams the body into the STAGING bucket and the same verification pipeline runs.
   */
  async proxyUpload(reportId: string, evidenceId: string, body: Readable, headers: IncomingHttpHeaders, actor: Actor): Promise<EvidenceView> {
    const report = await this.loadOwnDraft(reportId, actor, this.prisma);
    const ev = requireEvidence(report, evidenceId);
    if (ev.status === 'UPLOADED') return EvidenceService.toView(ev); // idempotent retry
    if (ev.status !== 'PENDING_UPLOAD') {
      throw new AppException(ErrorCode.INVALID_STATUS_TRANSITION, 'This evidence cannot be uploaded.', HttpStatus.UNPROCESSABLE_ENTITY);
    }

    const contentType = (headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (contentType !== ev.mimeType) {
      throw new AppException(ErrorCode.UNSUPPORTED_MEDIA_TYPE, `Content-Type must be '${ev.mimeType}' as declared for this evidence.`, HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    }
    const declaredSize = Number(ev.sizeBytes);
    const lengthHeader = headers['content-length'];
    if (lengthHeader === undefined) {
      throw new AppException(ErrorCode.LENGTH_REQUIRED, 'Content-Length header is required.', HttpStatus.LENGTH_REQUIRED);
    }
    if (Number(lengthHeader) !== declaredSize) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
        { field: 'content-length', message: `content-length must equal the declared size (${declaredSize} bytes)` },
      ]);
    }

    const uploadId = uuidv7();
    const upload = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM evidence WHERE id = ${evidenceId}::uuid FOR UPDATE`;
      const busy = await tx.evidenceUpload.findFirst({ where: { evidenceId, status: 'VERIFYING' } });
      if (busy && !isStale(busy)) throw new AppException(ErrorCode.UPLOAD_IN_PROGRESS, 'An upload of this evidence is in progress.', HttpStatus.CONFLICT);
      await tx.evidenceUpload.updateMany({ where: { evidenceId, status: 'AUTHORIZED' }, data: { status: 'ABORTED', failureCode: 'superseded' } });
      return tx.evidenceUpload.create({
        data: {
          id: uploadId,
          evidenceId,
          createdBy: actor.id,
          mode: 'PROXY',
          status: 'VERIFYING',
          claimedAt: new Date(),
          stagingKey: buildStagingKey(evidenceId, uploadId),
          expiresAt: new Date(Date.now() + this.sessionTtl * 1000),
        },
      });
    });

    try {
      await this.storage.putStagingStream(upload.stagingKey, body, {
        contentType: ev.mimeType,
        maxBytes: Math.min(declaredSize, MAX_EVIDENCE_BYTES),
        expectedSize: declaredSize,
      });
    } catch (err) {
      await this.markFailed(upload, err instanceof SizeLimitExceededError ? 'too_large' : isClientAbort(err) ? 'interrupted' : 'storage_error');
      if (err instanceof SizeLimitExceededError) {
        throw new AppException(ErrorCode.PAYLOAD_TOO_LARGE, 'Upload is larger than declared.', HttpStatus.PAYLOAD_TOO_LARGE);
      }
      if (isClientAbort(err)) {
        throw new AppException(ErrorCode.UPLOAD_INTERRUPTED, 'Upload was interrupted. Please retry.', HttpStatus.BAD_REQUEST);
      }
      this.logger.error({ err, reportId, evidenceId }, 'Evidence storage failed');
      throw storageUnavailable();
    }
    return this.finalize(report, ev, upload, actor);
  }

  // ================================================================== reading

  async listEvidence(reportId: string, actor: Actor): Promise<EvidenceView[]> {
    const report = await this.loadVisible(reportId, actor);
    return report.evidence.map((e) => EvidenceService.toView(e));
  }

  async getEvidence(reportId: string, evidenceId: string, actor: Actor): Promise<EvidenceView> {
    const report = await this.loadVisible(reportId, actor);
    return EvidenceService.toView(requireEvidence(report, evidenceId));
  }

  // ================================================================== downloads

  async downloadUrl(reportId: string, evidenceId: string, actor: Actor): Promise<DownloadView> {
    const report = await this.loadVisible(reportId, actor);
    const ev = requireEvidence(report, evidenceId);
    if (ev.status !== 'UPLOADED') {
      throw new AppException(ErrorCode.EVIDENCE_NOT_AVAILABLE, 'This evidence has not been uploaded yet.', HttpStatus.CONFLICT);
    }
    const index = report.evidence.findIndex((e) => e.id === ev.id) + 1;
    const filename = `${report.trackingCode}-${index}.${extensionFor(ev.mimeType)}`;
    const url = await this.storage.presignGet('evidence', ev.storageKey, this.downloadTtl, {
      versionId: ev.storageVersionId,
      contentType: ev.mimeType,
      disposition: `attachment; filename="${filename}"`,
    });
    await this.audit.record({
      action: AuditAction.EVIDENCE_DOWNLOAD_AUTHORIZED,
      entityType: 'evidence',
      entityId: ev.id,
      actorId: actor.id,
      metadata: { reportId, variant: 'original', asReviewer: report.reporterId !== actor.id },
    });
    return { url, expiresAt: new Date(Date.now() + this.downloadTtl * 1000).toISOString(), mimeType: ev.mimeType, sizeBytes: Number(ev.sizeBytes), sha256: ev.sha256 };
  }

  async thumbnailUrl(reportId: string, evidenceId: string, actor: Actor): Promise<DownloadView> {
    const report = await this.loadVisible(reportId, actor);
    requireEvidence(report, evidenceId);
    const thumb = await this.prisma.evidenceDerivative.findUnique({ where: { evidenceId_kind: { evidenceId, kind: 'THUMBNAIL' } } });
    if (!thumb) throw new AppException(ErrorCode.EVIDENCE_NOT_AVAILABLE, 'No thumbnail is available for this evidence.', HttpStatus.NOT_FOUND);
    const url = await this.storage.presignGet('derived', thumb.storageKey, this.downloadTtl, { contentType: thumb.mimeType, disposition: 'inline' });
    await this.audit.record({
      action: AuditAction.EVIDENCE_DOWNLOAD_AUTHORIZED,
      entityType: 'evidence',
      entityId: evidenceId,
      actorId: actor.id,
      metadata: { reportId, variant: 'thumbnail', asReviewer: report.reporterId !== actor.id },
    });
    return { url, expiresAt: new Date(Date.now() + this.downloadTtl * 1000).toISOString(), mimeType: thumb.mimeType, sizeBytes: thumb.sizeBytes, sha256: thumb.sha256 };
  }

  // ================================================================== internals

  /** Atomically moves the upload to VERIFYING (exactly one concurrent completion wins). */
  private async claim(uploadId: string): Promise<boolean> {
    const { count } = await this.prisma.evidenceUpload.updateMany({
      where: {
        id: uploadId,
        OR: [{ status: 'AUTHORIZED' }, { status: 'VERIFYING', claimedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } }],
      },
      data: { status: 'VERIFYING', claimedAt: new Date() },
    });
    return count === 1;
  }

  private async release(uploadId: string): Promise<void> {
    await this.prisma.evidenceUpload.updateMany({ where: { id: uploadId, status: 'VERIFYING' }, data: { status: 'AUTHORIZED', claimedAt: null } });
  }

  /** Checks that every part is present with the agreed sizes, then assembles the staging object. */
  private async assembleMultipart(upload: EvidenceUpload, ev: EvidenceRow): Promise<void> {
    const size = Number(ev.sizeBytes);
    let parts: UploadedPart[];
    try {
      parts = (await this.storage.listParts(upload.stagingKey, upload.s3UploadId!)).sort((a, b) => a.part - b.part);
    } catch (err) {
      if (!isNotFound(err)) {
        await this.release(upload.id);
        throw storageUnavailable();
      }
      // Assembled by an earlier, interrupted completion → continue with verification.
      if (await this.storage.statStaging(upload.stagingKey)) return;
      await this.markFailed(upload, 'expired');
      throw uploadGone('This upload has expired. Request a new upload authorization.', ErrorCode.UPLOAD_EXPIRED);
    }
    const n = upload.partCount!;
    const ps = upload.partSize!;
    const expectedSize = (p: number) => (p < n ? ps : size - (n - 1) * ps);
    const present = new Set(parts.map((p) => p.part));
    const missing = Array.from({ length: n }, (_, i) => i + 1).filter((p) => !present.has(p));
    const wrong = parts.filter((p) => p.part > n || p.size !== expectedSize(p.part));
    if (wrong.length > 0) {
      await this.reject(upload, ev, new VerificationFailure(
        ErrorCode.EVIDENCE_INTEGRITY_FAILED,
        'Uploaded parts do not match the declared file size.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { wrongParts: wrong.map((p) => ({ part: p.part, size: p.size })) },
      ));
    }
    if (missing.length > 0) {
      await this.release(upload.id);
      throw new AppException(
        ErrorCode.UPLOAD_INCOMPLETE,
        `${missing.length} part(s) have not been uploaded yet.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        missing.slice(0, 50).map((p) => ({ field: `parts.${p}`, message: 'not uploaded' })),
      );
    }
    try {
      await this.storage.completeMultipart(upload.stagingKey, upload.s3UploadId!, parts);
    } catch (err) {
      this.logger.error({ err, uploadId: upload.id }, 'Completing multipart upload failed');
      await this.release(upload.id);
      throw storageUnavailable();
    }
  }

  /** Runs the verification pipeline on a CLAIMED upload and records the result. */
  private async finalize(report: ReportCtx, ev: EvidenceRow, upload: EvidenceUpload, actor: Actor): Promise<EvidenceView> {
    let result;
    try {
      result = await this.verifier.verifyAndPromote({
        evidenceId: ev.id,
        reportId: report.id,
        uploadId: upload.id,
        stagingKey: upload.stagingKey,
        evidenceKey: ev.storageKey,
        kind: ev.kind,
        mimeType: ev.mimeType,
        declaredSize: Number(ev.sizeBytes),
        declaredSha256: ev.sha256,
        maxVideoSeconds: report.categoryRef.maxVideoSeconds,
      });
    } catch (err) {
      if (err instanceof VerificationFailure) {
        if (!err.discardStaging) {
          this.metrics.evidenceVerification.inc({ result: 'incomplete' });
          await this.release(upload.id);
          throw new AppException(err.code, err.message, err.status);
        }
        await this.reject(upload, ev, err);
      }
      this.logger.error({ err, uploadId: upload.id }, 'Evidence verification failed unexpectedly');
      await this.release(upload.id);
      throw storageUnavailable();
    }

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.evidence.updateMany({
        where: { id: ev.id, status: 'PENDING_UPLOAD' },
        data: {
          status: 'UPLOADED',
          serverSha256: result.sha256,
          uploadedAt: now,
          storageVersionId: result.versionId,
          durationMs: result.durationMs,
          width: result.width,
          height: result.height,
          fps: result.fps,
          processingStatus: 'PROCESSING',
          processingError: null,
        },
      });
      await tx.evidenceUpload.update({ where: { id: upload.id }, data: { status: 'VERIFIED', completedAt: now } });
      if (count === 1) {
        await tx.report.update({ where: { id: report.id }, data: { updatedAt: now } });
        await this.audit.record(
          {
            action: AuditAction.EVIDENCE_UPLOADED,
            entityType: 'evidence',
            entityId: ev.id,
            actorId: actor.id,
            metadata: {
              reportId: report.id,
              uploadId: upload.id,
              mode: upload.mode.toLowerCase(),
              sizeBytes: result.sizeBytes,
              sha256: result.sha256,
              versionId: result.versionId,
              durationMs: result.durationMs,
              width: result.width,
              height: result.height,
              fps: result.fps,
            },
          },
          tx,
        );
      }
      return tx.evidence.findUniqueOrThrow({ where: { id: ev.id }, include: { derivatives: { select: { kind: true } } } });
    });
    await this.storage.removeStaging(upload.stagingKey).catch(() => undefined);
    this.metrics.evidenceVerification.inc({ result: 'verified' });
    this.metrics.evidenceBytes.inc(result.sizeBytes);
    this.thumbnails.schedule(ev.id);
    return EvidenceService.toView(updated);
  }

  /** Records a rejected upload, discards the staging bytes and throws the client-facing error. */
  private async reject(upload: EvidenceUpload, ev: EvidenceRow, failure: VerificationFailure): Promise<never> {
    this.metrics.evidenceVerification.inc({ result: failure.code.toLowerCase() });
    await this.markFailed(upload, failure.code.toLowerCase());
    await this.audit.record({
      action: failure.code === ErrorCode.EVIDENCE_INTEGRITY_FAILED ? AuditAction.EVIDENCE_INTEGRITY_FAILED : AuditAction.EVIDENCE_REJECTED,
      entityType: 'evidence',
      entityId: ev.id,
      actorId: upload.createdBy,
      metadata: { reportId: ev.reportId, uploadId: upload.id, mode: upload.mode.toLowerCase(), code: failure.code, ...failure.audit } as Prisma.InputJsonObject,
    });
    throw new AppException(failure.code, failure.message, failure.status);
  }

  private async markFailed(upload: EvidenceUpload, failureCode: string): Promise<void> {
    await this.prisma.evidenceUpload.update({ where: { id: upload.id }, data: { status: 'FAILED', failureCode: failureCode.slice(0, 64) } });
    await this.discardStaging(upload);
  }

  private async discardStaging(upload: EvidenceUpload): Promise<void> {
    if (upload.s3UploadId) await this.storage.abortMultipart(upload.stagingKey, upload.s3UploadId).catch(() => undefined);
    await this.storage.removeStaging(upload.stagingKey).catch(() => undefined);
  }

  private async toUploadView(upload: EvidenceUpload, ev: Evidence, uploaded: UploadedPart[], reportLocked = false): Promise<UploadView> {
    const expired = upload.status === 'AUTHORIZED' && isExpired(upload);
    const status: UploadView['status'] = expired ? 'expired' : (upload.status.toLowerCase() as UploadView['status']);
    const active = status === 'authorized' && !reportLocked && ev.status === 'PENDING_UPLOAD';
    const size = Number(ev.sizeBytes);
    const base: UploadView = {
      uploadId: upload.id,
      evidenceId: ev.id,
      mode: upload.mode.toLowerCase() as UploadView['mode'],
      status,
      method: 'PUT',
      url: null,
      headers: upload.mode === 'SINGLE' ? { 'Content-Type': ev.mimeType } : {},
      partSize: upload.partSize,
      partCount: upload.partCount,
      parts: [],
      uploadedParts: uploaded.map((p) => ({ partNumber: p.part, sizeBytes: p.size })),
      expiresAt: upload.expiresAt.toISOString(),
      urlExpiresAt: null,
      completePath: `/api/v1/reports/${ev.reportId}/evidence/${ev.id}/uploads/${upload.id}/complete`,
      failureCode: upload.failureCode,
    };
    if (!active) return base;
    // Never hand out a URL that outlives the upload reference.
    const ttl = Math.max(1, Math.min(this.urlTtl, Math.floor((upload.expiresAt.getTime() - Date.now()) / 1000)));
    base.urlExpiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    if (upload.mode === 'SINGLE') {
      base.url = await this.storage.presignPut(upload.stagingKey, ttl);
      return base;
    }
    const have = new Set(uploaded.map((p) => p.part));
    const n = upload.partCount!;
    const ps = upload.partSize!;
    for (let p = 1; p <= n; p++) {
      if (have.has(p)) continue;
      base.parts.push({ partNumber: p, sizeBytes: p < n ? ps : size - (n - 1) * ps, url: await this.storage.presignPart(upload.stagingKey, upload.s3UploadId!, p, ttl) });
    }
    return base;
  }

  private async requireUpload(evidenceId: string, uploadId: string): Promise<EvidenceUpload> {
    const upload = await this.prisma.evidenceUpload.findFirst({ where: { id: uploadId, evidenceId } });
    if (!upload) throw new NotFoundAppException(ErrorCode.UPLOAD_NOT_FOUND, `Upload '${uploadId}' was not found.`);
    return upload;
  }

  /** The caller's own report (any status). Others' reports → 404, never 403 (ids cannot be probed). */
  private async loadOwn(reportId: string, actor: Actor): Promise<ReportCtx> {
    const report = await this.prisma.report.findFirst({ where: { id: reportId, deletedAt: null }, include: reportInclude });
    if (!report || report.reporterId !== actor.id) throw reportNotFound(reportId);
    return report;
  }

  private async loadOwnDraft(reportId: string, actor: Actor, db: Prisma.TransactionClient | PrismaService): Promise<ReportCtx> {
    const report = await db.report.findFirst({ where: { id: reportId, deletedAt: null }, include: reportInclude });
    if (!report || report.reporterId !== actor.id) throw reportNotFound(reportId);
    if (report.status !== 'DRAFT') throw notDraft();
    return report;
  }

  /** Reporter (any status) or reviewer (never other people's drafts) – same rule as report detail. */
  private async loadVisible(reportId: string, actor: Actor): Promise<ReportCtx> {
    const report = await this.prisma.report.findFirst({ where: { id: reportId, deletedAt: null }, include: reportInclude });
    const visible = report && (report.reporterId === actor.id || (isReviewer(actor.roles) && report.status !== 'DRAFT'));
    if (!report || !visible) throw reportNotFound(reportId);
    return report;
  }
}

function requireEvidence(report: ReportCtx, evidenceId: string): EvidenceRow {
  const ev = report.evidence.find((e) => e.id === evidenceId);
  if (!ev) throw new NotFoundAppException(ErrorCode.NOT_FOUND, `Evidence '${evidenceId}' was not found.`);
  return ev;
}

function isExpired(u: EvidenceUpload): boolean {
  return u.expiresAt.getTime() <= Date.now();
}

function isStale(u: EvidenceUpload): boolean {
  return !u.claimedAt || u.claimedAt.getTime() < Date.now() - STALE_CLAIM_MS;
}

function reportNotFound(id: string): NotFoundAppException {
  return new NotFoundAppException(ErrorCode.REPORT_NOT_FOUND, `Report '${id}' was not found.`);
}

function notDraft(): AppException {
  return new AppException(ErrorCode.INVALID_STATUS_TRANSITION, 'Evidence can only be changed while the report is a draft.', HttpStatus.UNPROCESSABLE_ENTITY);
}

function uploadGone(message: string, code: ErrorCode): AppException {
  return new AppException(code, message, HttpStatus.GONE);
}

function storageUnavailable(): AppException {
  return new AppException(ErrorCode.SERVICE_UNAVAILABLE, 'Evidence storage is unavailable. Please retry later.', HttpStatus.SERVICE_UNAVAILABLE);
}

function isClientAbort(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  return code === 'ECONNRESET' || code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ECONNABORTED' || (err as Error)?.message === 'aborted';
}

import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, ViolationCategory } from '../../generated/prisma/client.js';
import { Paginated } from '../common/dto/api-response.js';
import { parseInstant } from '../common/time.js';
import { AppException, ErrorCode, NotFoundAppException } from '../common/errors.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/auth.guard.js';
import { EvidenceService } from '../evidence/evidence.service.js';
import { LocationsRepository, type LocationInput, type LocationView } from '../locations/locations.repository.js';
import { NotificationsService, type StatusChangedEvent } from '../notifications/notifications.service.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CategoriesService } from './categories.service.js';
import { EvidenceUploadService } from './evidence-upload.service.js';
import type { CreateReportDto, EvidenceMetadataDto, ListReportsQueryDto, LocationInputDto, UpdateReportDto } from './dto/report-request.dto.js';
import type { ReportResponseDto, ReportSummaryResponseDto } from './dto/report-response.dto.js';
import { assertTransitionAllowed } from './report-status.policy.js';
import {
  computeClockSkewSec,
  deriveTimeWarnings,
  isKnownTimeZone,
  parseClientTime,
  parseClockSkewWarningSec,
} from './report-time.js';
import { CONTENT_EDITABLE, MAX_INCIDENT_AGE_DAYS, fromDbStatus, isReviewer, toDbStatus } from './report.constants.js';

/** Tolerance for timestamps slightly in the FUTURE (device clock a little ahead). Not the same as CLOCK_SKEW_WARNING_SEC (reviewer hint threshold). */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const detailInclude = {
  evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { derivatives: { select: { kind: true } } } },
  statusHistory: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  categoryRef: true,
} satisfies Prisma.ReportInclude;

type ReportWithDetail = Prisma.ReportGetPayload<{ include: typeof detailInclude }>;
type ReportRow = Prisma.ReportGetPayload<{ include: { categoryRef: true } }>;

export interface CreateResult {
  report: ReportResponseDto;
  /** False when an earlier request with the same Idempotency-Key already created it. */
  created: boolean;
}

/**
 * Citizen reporting workflow (ADR-0010):
 *   POST /reports (DRAFT, idempotent) → upload evidence (EvidenceUploadService, verified) → POST /reports/{id}/submit.
 * Every step is idempotent so clients can safely retry after network interruptions or restarts.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: LocationsRepository,
    private readonly evidence: EvidenceService,
    private readonly uploads: EvidenceUploadService,
    private readonly categories: CategoriesService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly metrics: MetricsService,
    config: ConfigService,
  ) {
    this.clockSkewWarningSec = parseClockSkewWarningSec(config.get<string>('CLOCK_SKEW_WARNING_SEC'));
  }

  /** `CLOCK_SKEW_WARNING_SEC` (default 300): threshold for the derived `clock_skew` time warning. */
  private readonly clockSkewWarningSec: number;

  // ------------------------------------------------------------------ create (DRAFT)

  /**
   * @param clientTime raw `X-Client-Time` header (device clock at send time). Measured ONCE, when the draft is created (201):
   *                   an idempotent replay (200) never changes the stored `clockSkewSec`.
   */
  async create(dto: CreateReportDto, actor: Actor, idempotencyKey: string | undefined, clientTime?: string): Promise<CreateResult> {
    const receivedAt = new Date();
    const key = requireIdempotencyKey(idempotencyKey);
    const clockSkewSec = measureClockSkew(clientTime, receivedAt);
    requireKnownTimeZone(dto.deviceTimezone);
    const category = await this.categories.requireEnabled(dto.category);
    validateEvidenceAgainstCategory(dto.evidence, category);
    const incident = parseIncidentAt(dto.incidentAt, 'incidentAt');
    const location = toLocationInput(dto.location);

    const existing = await this.prisma.report.findUnique({
      where: { reporterId_clientRequestId: { reporterId: actor.id, clientRequestId: key } },
      include: detailInclude,
    });
    if (existing) return { report: await this.replay(existing, dto, actor), created: false };

    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const locationId = await this.locations.create(location, tx);
        const trackingCode = await nextTrackingCode(tx);
        const report = await tx.report.create({
          data: {
            trackingCode,
            reporterId: actor.id,
            category: category.code,
            status: 'DRAFT',
            clientRequestId: key,
            description: dto.description ?? null,
            incidentAt: incident.date,
            incidentUtcOffsetMin: incident.offsetMinutes,
            deviceTimezone: dto.deviceTimezone ?? null,
            clockSkewSec,
            locationId,
          },
        });
        await tx.reportStatusHistory.create({ data: { reportId: report.id, fromStatus: null, toStatus: 'DRAFT', changedBy: actor.id } });
        await this.evidence.createPending(report.id, dto.evidence, tx);
        await this.audit.record(
          {
            action: AuditAction.REPORT_CREATED,
            entityType: 'report',
            entityId: report.id,
            actorId: actor.id,
            metadata: { category: category.code, evidenceCount: dto.evidence.length, status: 'draft' },
          },
          tx,
        );
        return report.id;
      });
      return { report: await this.getById(id, actor), created: true };
    } catch (err) {
      // Two concurrent requests with the same key: the unique index lets exactly one win.
      if ((err as { code?: string }).code === 'P2002') {
        const winner = await this.prisma.report.findUnique({
          where: { reporterId_clientRequestId: { reporterId: actor.id, clientRequestId: key } },
          include: detailInclude,
        });
        if (winner) return { report: await this.replay(winner, dto, actor), created: false };
      }
      throw err;
    }
  }

  /** Same key must mean the same request; otherwise the client has a bug → 409, never a silent mix-up. */
  private async replay(existing: ReportWithDetail, dto: CreateReportDto, actor: Actor): Promise<ReportResponseDto> {
    const sameCategory = existing.category === dto.category;
    const existingHashes = existing.evidence.map((e) => e.sha256).sort().join(',');
    const requestHashes = dto.evidence.map((e) => e.sha256.toLowerCase()).sort().join(',');
    if (!sameCategory || existingHashes !== requestHashes || existing.deletedAt) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_CONFLICT,
        'This Idempotency-Key was already used for a different report.',
        HttpStatus.CONFLICT,
      );
    }
    return this.getById(existing.id, actor);
  }

  // ------------------------------------------------------------------ submit (DRAFT → SUBMITTED)

  /**
   * The citizen confirms the report. Business rules: only the reporter, only from DRAFT, evidence
   * count within the category limits and ALL evidence uploaded and verified. Idempotent: submitting
   * an already submitted report returns it unchanged (duplicate taps / retries never fail).
   */
  async submit(id: string, actor: Actor): Promise<ReportResponseDto> {
    let event: StatusChangedEvent | undefined;
    await this.prisma.$transaction(async (tx) => {
      const report = await tx.report.findFirst({ where: { id, deletedAt: null }, include: detailInclude });
      if (!report || report.reporterId !== actor.id) {
        throw new NotFoundAppException(ErrorCode.REPORT_NOT_FOUND, `Report '${id}' was not found.`);
      }
      if (report.status !== 'DRAFT') return; // already submitted → idempotent success

      const cat = report.categoryRef;
      const missing = report.evidence.filter((e) => e.status !== 'UPLOADED');
      const problems: { field: string; message: string }[] = [];
      if (report.evidence.length < cat.minEvidence) problems.push({ field: 'evidence', message: `at least ${cat.minEvidence} evidence item(s) required` });
      if (missing.length > 0) problems.push({ field: 'evidence', message: `${missing.length} evidence item(s) not uploaded yet` });
      if (problems.length > 0) {
        throw new AppException(ErrorCode.EVIDENCE_INCOMPLETE, 'The report cannot be submitted yet.', HttpStatus.UNPROCESSABLE_ENTITY, problems);
      }

      // Guarded update: concurrent submits → exactly one transition.
      const { count } = await tx.report.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'SUBMITTED', submittedAt: new Date(), version: { increment: 1 } },
      });
      if (count !== 1) return;
      await tx.reportStatusHistory.create({ data: { reportId: id, fromStatus: 'DRAFT', toStatus: 'SUBMITTED', changedBy: actor.id } });
      await this.audit.record(
        { action: AuditAction.REPORT_SUBMITTED, entityType: 'report', entityId: id, actorId: actor.id, metadata: { evidenceCount: report.evidence.length } },
        tx,
      );
      event = { reportId: id, trackingCode: report.trackingCode, reporterId: report.reporterId, from: 'draft', to: 'submitted' };
    });
    if (event) {
      this.metrics.reportsSubmitted.inc();
      this.notifications.reportStatusChanged(event);
    }
    return this.getById(id, actor);
  }

  // ------------------------------------------------------------------ cancel (delete draft)

  /** Cancels a draft: soft-deletes it and removes its stored/staged bytes (delete markers; versions kept). */
  async deleteDraft(id: string, actor: Actor): Promise<void> {
    const report = await this.prisma.report.findFirst({ where: { id, deletedAt: null }, include: detailInclude });
    if (!report || report.reporterId !== actor.id) {
      throw new NotFoundAppException(ErrorCode.REPORT_NOT_FOUND, `Report '${id}' was not found.`);
    }
    if (report.status !== 'DRAFT') {
      throw new AppException(
        ErrorCode.INVALID_STATUS_TRANSITION,
        'Only drafts can be cancelled. Submitted reports stay on record.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.report.update({ where: { id }, data: { deletedAt: new Date(), version: { increment: 1 } } });
      await this.audit.record({ action: AuditAction.REPORT_DRAFT_DELETED, entityType: 'report', entityId: id, actorId: actor.id }, tx);
    });
    const ids = report.evidence.map((e) => e.id);
    const [uploads, derivatives] = await Promise.all([
      this.prisma.evidenceUpload.findMany({ where: { evidenceId: { in: ids } } }),
      this.prisma.evidenceDerivative.findMany({ where: { evidenceId: { in: ids } } }),
    ]);
    await this.prisma.evidenceUpload.updateMany({ where: { evidenceId: { in: ids }, status: 'AUTHORIZED' }, data: { status: 'ABORTED', failureCode: 'draft_cancelled' } });
    await Promise.all(
      report.evidence.map((e) =>
        this.uploads.cleanupObjects(
          e,
          uploads.filter((u) => u.evidenceId === e.id),
          derivatives.filter((d) => d.evidenceId === e.id),
        ),
      ),
    );
  }

  // ------------------------------------------------------------------ read

  async list(query: ListReportsQueryDto, actor: Actor): Promise<Paginated<ReportSummaryResponseDto>> {
    const reviewer = isReviewer(actor.roles);
    if (!reviewer && query.reporterId && query.reporterId !== actor.id) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Citizens can only list their own reports.', HttpStatus.FORBIDDEN);
    }
    if (reviewer && query.status === 'draft' && query.reporterId !== actor.id) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Drafts are private to their reporter.', HttpStatus.FORBIDDEN);
    }

    const where: Prisma.ReportWhereInput = {
      deletedAt: null,
      reporterId: reviewer ? query.reporterId : actor.id,
      // Drafts are unfinished and private: hidden unless explicitly requested by their owner.
      status: query.status ? toDbStatus(query.status) : { not: 'DRAFT' },
      ...(query.category ? { category: query.category } : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.report.findMany({
        where,
        include: { categoryRef: true },
        // id as tie-breaker gives a stable order across pages.
        orderBy: [{ [query.sortBy]: query.sortOrder }, { id: 'asc' }],
        skip: query.skip,
        take: query.pageSize,
      }),
      this.prisma.report.count({ where }),
    ]);

    const locations = await this.locations.findByIds(rows.flatMap((r) => (r.locationId ? [r.locationId] : [])));
    return new Paginated(
      rows.map((r) => toSummary(r, r.locationId ? locations.get(r.locationId) : undefined)),
      query.page,
      query.pageSize,
      total,
    );
  }

  async getById(id: string, actor: Actor): Promise<ReportResponseDto> {
    const report = await this.findVisible(id, actor, this.prisma);
    const locations = await this.locations.findByIds(report.locationId ? [report.locationId] : []);
    return toDetail(report, report.locationId ? locations.get(report.locationId) : undefined, this.clockSkewWarningSec);
  }

  // ------------------------------------------------------------------ update (content in DRAFT, review decisions)

  async update(id: string, dto: UpdateReportDto, actor: Actor): Promise<ReportResponseDto> {
    const hasContentChange =
      dto.category !== undefined || dto.incidentAt !== undefined || dto.location !== undefined || dto.description !== undefined;
    if (!hasContentChange && dto.status === undefined) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
        { message: 'At least one updatable field must be provided' },
      ]);
    }
    if (dto.statusReason !== undefined && dto.status === undefined) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
        { field: 'statusReason', message: 'statusReason can only be sent together with status' },
      ]);
    }
    const incident = dto.incidentAt !== undefined ? parseIncidentAt(dto.incidentAt, 'incidentAt') : undefined;
    const location = dto.location ? toLocationInput(dto.location) : undefined;
    const newCategory = dto.category !== undefined ? await this.categories.requireEnabled(dto.category) : undefined;

    let statusEvent: StatusChangedEvent | undefined;

    await this.prisma.$transaction(async (tx) => {
      const current = await this.findVisible(id, actor, tx);
      const isReporter = current.reporterId === actor.id;
      const currentStatus = fromDbStatus(current.status);

      if (current.version !== dto.version) throw versionConflict(current.version);

      if (hasContentChange) {
        if (!isReporter) {
          throw new AppException(ErrorCode.FORBIDDEN, 'Only the reporter can edit report content.', HttpStatus.FORBIDDEN);
        }
        if (!CONTENT_EDITABLE.has(currentStatus)) {
          throw new AppException(
            ErrorCode.INVALID_STATUS_TRANSITION,
            `Report content cannot be edited in status '${currentStatus}'.`,
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }
        if (newCategory) validateEvidenceAgainstCategory(current.evidence.map(toMetadata), newCategory);
      }

      const statusChange = dto.status !== undefined && dto.status !== currentStatus ? dto.status : undefined;
      if (statusChange) {
        assertTransitionAllowed(currentStatus, statusChange, { userId: actor.id, roles: actor.roles, isReporter }, dto.statusReason);
      }

      if (location && current.locationId) await this.locations.update(current.locationId, location, tx);

      // Optimistic lock: only succeeds if nobody else updated the row in between.
      const { count } = await tx.report.updateMany({
        where: { id, version: dto.version, deletedAt: null },
        data: {
          version: { increment: 1 },
          ...(newCategory ? { category: newCategory.code } : {}),
          ...(incident ? { incidentAt: incident.date, incidentUtcOffsetMin: incident.offsetMinutes } : {}),
          ...(dto.description !== undefined ? { description: dto.description === '' ? null : dto.description } : {}),
          ...(statusChange ? { status: toDbStatus(statusChange) } : {}),
        },
      });
      if (count !== 1) throw versionConflict();

      if (location && !current.locationId) {
        const locationId = await this.locations.create(location, tx);
        await tx.report.update({ where: { id }, data: { locationId } });
      }

      const changedFields = (['category', 'incidentAt', 'location', 'description'] as const).filter((f) => dto[f] !== undefined);
      if (changedFields.length > 0) {
        await this.audit.record(
          { action: AuditAction.REPORT_UPDATED, entityType: 'report', entityId: id, actorId: actor.id, metadata: { changedFields } },
          tx,
        );
      }

      if (statusChange) {
        await tx.reportStatusHistory.create({
          data: { reportId: id, fromStatus: current.status, toStatus: toDbStatus(statusChange), changedBy: actor.id, reason: dto.statusReason ?? null },
        });
        await this.audit.record(
          { action: AuditAction.REPORT_STATUS_CHANGED, entityType: 'report', entityId: id, actorId: actor.id, metadata: { from: currentStatus, to: statusChange } },
          tx,
        );
        statusEvent = { reportId: id, trackingCode: current.trackingCode, reporterId: current.reporterId, from: currentStatus, to: statusChange };
      }
    });

    // After commit: notification problems must never roll back the change.
    if (statusEvent) this.notifications.reportStatusChanged(statusEvent);
    return this.getById(id, actor);
  }

  /**
   * Loads a report the actor may see. Citizens only see their own reports; reviewers see submitted
   * reports but never other people's drafts. Anything else → 404 (not 403) so ids cannot be probed.
   */
  private async findVisible(id: string, actor: Actor, db: Prisma.TransactionClient | PrismaService): Promise<ReportWithDetail> {
    const report = await db.report.findFirst({ where: { id, deletedAt: null }, include: detailInclude });
    const own = report?.reporterId === actor.id;
    const visible = report && (own || (isReviewer(actor.roles) && report.status !== 'DRAFT'));
    if (!report || !visible) throw new NotFoundAppException(ErrorCode.REPORT_NOT_FOUND, `Report '${id}' was not found.`);
    return report;
  }
}

// ------------------------------------------------------------------ helpers

function requireIdempotencyKey(key: string | undefined): string {
  if (!key || !UUID.test(key)) {
    throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
      { field: 'Idempotency-Key', message: 'Idempotency-Key header (UUID) is required to create a report' },
    ]);
  }
  return key.toLowerCase();
}

/** Per-category evidence rules from the catalogue (count, media kinds, video length). */
function validateEvidenceAgainstCategory(items: Pick<EvidenceMetadataDto, 'kind' | 'durationSeconds' | 'sha256'>[], cat: ViolationCategory): void {
  const problems: { field: string; message: string }[] = [];
  const seen = new Set<string>();
  items.forEach((item, i) => {
    const h = item.sha256?.toLowerCase();
    if (h && seen.has(h)) problems.push({ field: `evidence.${i}.sha256`, message: 'the same file is listed more than once' });
    if (h) seen.add(h);
  });
  if (items.length < cat.minEvidence) problems.push({ field: 'evidence', message: `at least ${cat.minEvidence} evidence item(s) required for '${cat.code}'` });
  if (items.length > cat.maxEvidence) problems.push({ field: 'evidence', message: `at most ${cat.maxEvidence} evidence items allowed for '${cat.code}'` });
  const allowed = cat.allowedMediaKinds.map((k) => (k === 'PHOTO' ? 'photo' : 'video'));
  items.forEach((item, i) => {
    if (!allowed.includes(item.kind)) problems.push({ field: `evidence.${i}.kind`, message: `${item.kind} is not allowed for '${cat.code}'` });
    if (item.kind === 'video' && cat.maxVideoSeconds !== null) {
      if (item.durationSeconds === undefined) problems.push({ field: `evidence.${i}.durationSeconds`, message: 'durationSeconds is required for videos' });
      else if (item.durationSeconds > cat.maxVideoSeconds) {
        problems.push({ field: `evidence.${i}.durationSeconds`, message: `video must not be longer than ${cat.maxVideoSeconds} seconds` });
      }
    }
  });
  if (problems.length > 0) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, problems);
}

function toMetadata(e: { kind: 'PHOTO' | 'VIDEO'; sha256: string }): Pick<EvidenceMetadataDto, 'kind' | 'durationSeconds' | 'sha256'> {
  // Existing evidence was already validated at creation; duration is not re-checked on category change.
  return { kind: e.kind === 'PHOTO' ? 'photo' : 'video', durationSeconds: 0, sha256: e.sha256 };
}

async function nextTrackingCode(tx: Prisma.TransactionClient): Promise<string> {
  const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('report_tracking_seq') AS n`;
  const n = rows[0]?.n;
  if (n === undefined) throw new Error('Tracking sequence returned no value');
  return `TG-${new Date().getUTCFullYear()}-${n.toString().padStart(6, '0')}`;
}

function parseIncidentAt(value: string, field: string): { date: Date; offsetMinutes: number | null } {
  const parsed = parseInstant(value);
  const now = Date.now();
  const problems: string[] = [];
  if (!parsed.valid) problems.push(`${field} must be a valid date with an offset between -14:00 and +14:00`);
  else if (parsed.date.getTime() > now + CLOCK_SKEW_MS) problems.push(`${field} must not be in the future`);
  else if (parsed.date.getTime() < now - MAX_INCIDENT_AGE_DAYS * DAY_MS) problems.push(`${field} must not be older than ${MAX_INCIDENT_AGE_DAYS} days`);
  if (problems.length > 0) {
    throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, problems.map((message) => ({ field, message })));
  }
  return { date: parsed.date, offsetMinutes: parsed.offsetMinutes };
}

/** DTO → repository input. The GPS fix time (device clock) must at least be a real, non-future instant. */
function toLocationInput(dto: LocationInputDto): LocationInput {
  let capturedAt: Date | undefined;
  if (dto.capturedAt !== undefined) {
    const parsed = parseInstant(dto.capturedAt);
    if (!parsed.valid || parsed.date.getTime() > Date.now() + CLOCK_SKEW_MS) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
        { field: 'location.capturedAt', message: 'location.capturedAt must be a valid date and not in the future' },
      ]);
    }
    capturedAt = parsed.date;
  }
  assertLocationConsistency(dto);
  return {
    latitude: dto.latitude,
    longitude: dto.longitude,
    ...(dto.accuracyM !== undefined ? { accuracyM: dto.accuracyM } : {}),
    ...(dto.source !== undefined ? { source: dto.source } : {}),
    ...(capturedAt ? { capturedAt } : {}),
    ...(dto.mockProvider !== undefined ? { mockProvider: dto.mockProvider } : {}),
    ...(dto.address !== undefined ? { address: dto.address } : {}),
    ...(dto.city !== undefined ? { city: dto.city } : {}),
    ...(dto.district !== undefined ? { district: dto.district } : {}),
    ...(dto.permissionStatus !== undefined ? { permissionStatus: dto.permissionStatus } : {}),
    ...(dto.permissionAccuracy !== undefined ? { permissionAccuracy: dto.permissionAccuracy } : {}),
    ...(dto.fixKind !== undefined ? { fixKind: dto.fixKind } : {}),
    ...(dto.deviceFix !== undefined ? { deviceFix: { latitude: dto.deviceFix.latitude, longitude: dto.deviceFix.longitude } } : {}),
  };
}

/**
 * Faz 6 cross-field rules (docs/location/gps-and-time.md section 6.2). A correctly working client cannot produce these
 * combinations, so they are rejected (400 VALIDATION_FAILED) instead of stored and flagged. Messages never repeat the
 * submitted values (coordinates must not reach logs or responses).
 */
function assertLocationConsistency(dto: LocationInputDto): void {
  const problems: { field: string; message: string }[] = [];
  if (dto.source === 'device_gps' && dto.permissionStatus !== undefined && dto.permissionStatus !== 'granted') {
    problems.push({ field: 'location.permissionStatus', message: "permissionStatus must be 'granted' when source is device_gps" });
  }
  if (dto.permissionAccuracy !== undefined && dto.permissionAccuracy !== 'unknown' && dto.permissionStatus !== 'granted') {
    problems.push({ field: 'location.permissionAccuracy', message: "permissionAccuracy must be omitted or 'unknown' unless permissionStatus is 'granted'" });
  }
  if (dto.fixKind !== undefined && dto.source !== 'device_gps') {
    problems.push({ field: 'location.fixKind', message: 'fixKind is only allowed when source is device_gps' });
  }
  if (dto.deviceFix !== undefined && dto.source !== 'manual') {
    problems.push({ field: 'location.deviceFix', message: 'deviceFix is only allowed when source is manual' });
  }
  if (problems.length > 0) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, problems);
}

/** `X-Client-Time` → `clockSkewSec` (null when the header is absent). A malformed value is a client bug: 400, not silently ignored. */
function measureClockSkew(header: string | undefined, receivedAt: Date): number | null {
  if (header === undefined) return null;
  const clientTime = parseClientTime(header.trim());
  if (!clientTime) {
    throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
      { field: 'X-Client-Time', message: 'X-Client-Time must be an ISO-8601 date-time with an offset, e.g. 2026-12-06T10:15:00.000+03:00 (Z allowed)' },
    ]);
  }
  return computeClockSkewSec(clientTime, receivedAt);
}

function requireKnownTimeZone(timeZone: string | undefined): void {
  if (timeZone !== undefined && !isKnownTimeZone(timeZone)) {
    throw new AppException(ErrorCode.VALIDATION_FAILED, 'Request validation failed.', HttpStatus.BAD_REQUEST, [
      { field: 'deviceTimezone', message: 'deviceTimezone is not a known IANA time zone' },
    ]);
  }
}

function versionConflict(currentVersion?: number): AppException {
  return new AppException(
    ErrorCode.VERSION_CONFLICT,
    currentVersion
      ? `The report was modified by someone else (current version ${currentVersion}). Reload and retry.`
      : 'The report was modified by someone else. Reload and retry.',
    HttpStatus.CONFLICT,
  );
}

function locationLabel(loc?: LocationView): string | null {
  if (!loc) return null;
  const parts = [loc.district, loc.city].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(', ') : null;
}

function toSummary(r: ReportRow, loc?: LocationView): ReportSummaryResponseDto {
  return {
    id: r.id,
    trackingCode: r.trackingCode,
    category: r.category,
    categoryLabel: r.categoryRef.labelTr,
    status: fromDbStatus(r.status),
    incidentAt: r.incidentAt.toISOString(),
    incidentUtcOffsetMinutes: r.incidentUtcOffsetMin,
    submittedAt: r.submittedAt?.toISOString() ?? null,
    locationLabel: locationLabel(loc),
    version: r.version,
  };
}

function toDetail(r: ReportWithDetail, loc: LocationView | undefined, clockSkewWarningSec: number): ReportResponseDto {
  return {
    ...toSummary(r, loc),
    description: r.description,
    location: loc
      ? {
          latitude: loc.latitude,
          longitude: loc.longitude,
          accuracyM: loc.accuracyM,
          source: loc.source,
          capturedAt: loc.capturedAt,
          mockProvider: loc.mockProvider,
          address: loc.address,
          city: loc.city,
          district: loc.district,
          permissionStatus: loc.permissionStatus,
          permissionAccuracy: loc.permissionAccuracy,
          fixKind: loc.fixKind,
          deviceFixDistanceM: loc.deviceFixDistanceM,
        }
      : null,
    deviceTimezone: r.deviceTimezone,
    clockSkewSec: r.clockSkewSec,
    timeWarnings: deriveTimeWarnings(
      { clockSkewSec: r.clockSkewSec, deviceTimezone: r.deviceTimezone, incidentAt: r.incidentAt, incidentUtcOffsetMin: r.incidentUtcOffsetMin },
      clockSkewWarningSec,
    ),
    evidence: r.evidence.map((e) => EvidenceService.toView(e)),
    statusHistory: r.statusHistory.map((h) => ({
      fromStatus: h.fromStatus ? fromDbStatus(h.fromStatus) : null,
      toStatus: fromDbStatus(h.toStatus),
      reason: h.reason,
      createdAt: h.createdAt.toISOString(),
    })),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

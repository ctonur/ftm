import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../common/context/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const AuditAction = {
  REPORT_CREATED: 'report.created',
  REPORT_UPDATED: 'report.updated',
  REPORT_STATUS_CHANGED: 'report.status_changed',
  REPORT_SUBMITTED: 'report.submitted',
  REPORT_DRAFT_DELETED: 'report.draft_deleted',
  EVIDENCE_UPLOADED: 'evidence.uploaded',
  EVIDENCE_INTEGRITY_FAILED: 'evidence.integrity_failed',
  EVIDENCE_REJECTED: 'evidence.rejected',
  EVIDENCE_ADDED: 'evidence.added',
  EVIDENCE_REMOVED: 'evidence.removed',
  EVIDENCE_UPLOAD_AUTHORIZED: 'evidence.upload_authorized',
  EVIDENCE_UPLOAD_ABORTED: 'evidence.upload_aborted',
  EVIDENCE_DOWNLOAD_AUTHORIZED: 'evidence.download_authorized',
  EVIDENCE_THUMBNAIL_CREATED: 'evidence.thumbnail_created',
} as const;
export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction];

export interface AuditEntry {
  action: AuditAction;
  entityType: 'report' | 'user' | 'evidence';
  entityId?: string;
  actorId?: string;
  metadata?: Prisma.InputJsonValue;
}

type Tx = Prisma.TransactionClient;

/**
 * Append-only audit trail (UPDATE/DELETE/TRUNCATE are blocked by DB triggers).
 * Pass the transaction client so the audit row commits atomically with the change.
 * Never put personal data (e-mail, free text, exact coordinates) in metadata.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, tx?: Tx): Promise<void> {
    const ctx = RequestContext.get();
    await (tx ?? this.prisma).auditLog.create({
      data: {
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        actorId: entry.actorId ?? ctx?.userId ?? null,
        correlationId: ctx?.correlationId ?? null,
        ipAddress: ctx?.ip ?? null,
        ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
      },
    });
  }
}

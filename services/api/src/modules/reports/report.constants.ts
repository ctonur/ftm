import type { ReportStatus as DbReportStatus } from '../../generated/prisma/enums.js';
import type { AppRole } from '../auth/token-verifier.service.js';

import { REPORT_STATUSES, type ReportStatusCode } from '../common/report-status.js';

export { REPORT_STATUSES };
export type { ReportStatusCode };

/** Category codes are data (violation_categories table), validated against the catalogue at runtime. */
export const CATEGORY_CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

export const toDbStatus = (s: ReportStatusCode): DbReportStatus => s.toUpperCase() as DbReportStatus;
export const fromDbStatus = (s: DbReportStatus): ReportStatusCode => s.toLowerCase() as ReportStatusCode;

type Actor = 'reporter' | 'reviewer' | 'system';

/**
 * Backend business rules for status changes – the ONLY way a status can change (ADR-0010).
 * - draft → submitted happens exclusively through POST /reports/{id}/submit, which also checks
 *   that all evidence is uploaded and verified ('submit' marker below).
 * - `processing` is set only by the system (media / AI pipeline), never through the public API.
 * - Review decisions require an authenticated human with REVIEWER or ADMIN role (ADR-0005).
 * - There is no status that represents a fine or an authority's acceptance.
 */
export const STATUS_TRANSITIONS: Readonly<Record<ReportStatusCode, Partial<Record<ReportStatusCode, Actor | 'submit'>>>> = {
  draft: { submitted: 'submit' },
  submitted: { processing: 'system', under_review: 'reviewer' },
  processing: { under_review: 'reviewer' },
  under_review: { approved_for_review: 'reviewer', rejected: 'reviewer' },
  approved_for_review: { closed: 'reviewer' },
  rejected: { closed: 'reviewer' },
  closed: {},
};

/** Statuses that require a reason when entered. */
export const REASON_REQUIRED: ReadonlySet<ReportStatusCode> = new Set(['rejected']);

/**
 * Citizen-editable content (description) may change only while the report is a DRAFT.
 * After submission the evidence package is frozen (integrity).
 */
export const CONTENT_EDITABLE: ReadonlySet<ReportStatusCode> = new Set(['draft']);

export const REVIEWER_ROLES: ReadonlySet<AppRole> = new Set<AppRole>(['REVIEWER', 'ADMIN']);

/** True if any of the actor's token roles is a reviewer role. */
export const isReviewer = (roles: readonly AppRole[]): boolean => roles.some((r) => REVIEWER_ROLES.has(r));

/** Absolute upper bound; per-category limits (violation_categories.max_evidence) are lower. */
export const MAX_EVIDENCE_PER_REPORT = 10;
export const MAX_EVIDENCE_BYTES = 500 * 1024 * 1024; // keep in sync with evidence_size_max_chk
/** How far back an incident may be reported. */
export const MAX_INCIDENT_AGE_DAYS = 90;

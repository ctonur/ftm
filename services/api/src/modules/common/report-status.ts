/**
 * Public API status codes. MUST equal REPORT_STATUSES in packages/shared-types
 * (enforced by report.constants.spec.ts). The DB uses UPPER_CASE enum values.
 *
 * `approved_for_review` = passed the internal pre-review and may be handed to the competent
 * authority for THEIR review. It never means an authority (e.g. EGM) accepted the report.
 */
export const REPORT_STATUSES = [
  'draft',
  'submitted',
  'processing',
  'under_review',
  'approved_for_review',
  'rejected',
  'closed',
] as const;
export type ReportStatusCode = (typeof REPORT_STATUSES)[number];

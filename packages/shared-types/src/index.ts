/**
 * Trafik Gözü – shared domain types.
 *
 * Single source of truth for types used by the mobile app, admin web and API.
 * Phase 1 defines the minimum needed by the mobile UI; the API contract will be
 * formalised (OpenAPI) in a later phase. See docs/api/README.md.
 */

/**
 * Known violation category codes (stable API identifiers). Which ones are ENABLED is data:
 * the API's `GET /api/v1/categories` returns the active catalogue (Phase 4: only illegal_parking).
 */
export const VIOLATION_CATEGORY_CODES = [
  'red_light',
  'wrong_way',
  'illegal_parking',
  'disabled_parking',
  'emergency_lane',
  'mobile_phone',
  'seat_belt',
  'dangerous_overtaking',
  'pedestrian_right_of_way',
  'other',
] as const;

export type ViolationCategoryCode = (typeof VIOLATION_CATEGORY_CODES)[number];

/**
 * Lifecycle of a report – controlled exclusively by backend business rules (ADR-0010).
 * There is deliberately NO state that represents an automatically issued fine, and
 * `approved_for_review` does NOT mean an authority (e.g. EGM) has accepted the report:
 * it only means the report passed internal pre-review. AI may only produce suggestions;
 * every decision is taken by an authorised human reviewer (ADR-0005).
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

export type ReportStatus = (typeof REPORT_STATUSES)[number];

export interface GeoPoint {
  latitude: number;
  longitude: number;
  /** Horizontal accuracy in metres, if known. */
  accuracyM?: number;
}

export type MediaKind = 'photo' | 'video';

export interface EvidenceMedia {
  id: string;
  kind: MediaKind;
  /** SHA-256 of the original bytes – used for chain-of-custody integrity. */
  sha256: string;
  capturedAt: string; // ISO-8601
}

export interface ReportSummary {
  id: string;
  /** Human-friendly tracking number shown to the citizen, e.g. TG-2026-000123. */
  trackingCode: string;
  /** Catalogue code (string: new categories need no client release). */
  category: string;
  categoryLabel?: string;
  status: ReportStatus;
  incidentAt: string; // ISO-8601
  /** ISO-8601; null while the report is a draft. */
  submittedAt: string | null;
  locationLabel?: string | null;
  version?: number;
}

/** A category from the catalogue (GET /api/v1/categories). */
export interface ViolationCategory {
  code: string;
  label: string;
  description: string | null;
  icon: string | null;
  minEvidence: number;
  maxEvidence: number;
  allowedMediaKinds: MediaKind[];
  maxVideoSeconds: number | null;
}

export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  phoneVerified: boolean;
}

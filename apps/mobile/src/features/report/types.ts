import type { CategoryRules } from '@trafik-gozu/validation';
import { instant, isoWithOffset } from './time';

/** Evidence picked/captured by the user. `uri` may point to a temporary file (camera/picker cache). */
export interface PickedMedia {
  uri: string;
  kind: 'photo' | 'video';
  mimeType: string;
  source: 'camera' | 'gallery';
  /** ISO-8601 – capture time (camera) or EXIF DateTimeOriginal (gallery), if known. */
  capturedAt: string | null;
  durationSeconds?: number;
  width?: number;
  height?: number;
  /** File name reported by the gallery (informational; camera captures have none). */
  fileName?: string;
}

/**
 * Evidence stored with a draft: a BYTE-IDENTICAL copy of the original file inside the app sandbox
 * (EXIF untouched), plus its SHA-256 computed on the device at import time.
 */
export interface DraftEvidence extends Omit<PickedMedia, 'uri'> {
  id: string;
  uri: string;
  sizeBytes: number;
  sha256: string;
  /** Set once the server created the evidence record. */
  serverEvidenceId?: string;
  /** True once the server stored and verified the bytes. */
  uploaded?: boolean;
  /** Current server upload reference (direct upload) – lets a restarted app resume missing parts. */
  uploadId?: string;
  /** The server refused this file (changed file / unsupported or unreadable / too long) – the user should replace it. */
  rejected?: 'integrity' | 'rejected';
}

export interface DraftLocation {
  latitude: number;
  longitude: number;
  accuracyM?: number;
  capturedAt: string;
  /** Android reports mock-location providers; shown as a warning, never silently used. */
  mocked?: boolean;
}

export type SubmissionPhase = 'creating' | 'uploading' | 'submitting' | 'submitted' | 'failed';
export type SubmissionErrorCode = 'network' | 'auth' | 'validation' | 'integrity' | 'rejected' | 'conflict' | 'server' | 'file_missing';

/** Persisted progress of a submission, so it can resume after a network failure or app restart. */
export interface SubmissionState {
  /** Sent as Idempotency-Key: re-sending never creates a second report. */
  idempotencyKey: string;
  phase: SubmissionPhase;
  serverReportId?: string;
  trackingCode?: string;
  lastError?: SubmissionErrorCode;
  lastErrorMessage?: string;
  updatedAt: string;
}

export interface ReportDraft {
  id: string;
  /** Keycloak subject of the user who created it – drafts are only shown to their owner. */
  ownerSub: string;
  category: string;
  categoryLabel: string;
  rules: CategoryRules;
  description: string;
  evidence: DraftEvidence[];
  location: DraftLocation | null;
  createdAt: string;
  updatedAt: string;
  submission: SubmissionState | null;
}

/**
 * Incident time = earliest evidence capture time (ordered by INSTANT – strings with different UTC offsets do not sort
 * lexicographically), falling back to when the draft was started. The string keeps the original UTC offset.
 */
export function incidentAtOf(d: ReportDraft): string {
  const times = d.evidence.map((e) => e.capturedAt).filter((t): t is string => !!t && !Number.isNaN(instant(t)));
  const earliest = times.sort((a, b) => instant(a) - instant(b))[0];
  return earliest ?? isoWithOffset(new Date(d.createdAt));
}

/**
 * Trafik Gözü – typed HTTP client for services/api (REST, /api/v1).
 *
 * Uses the platform `fetch` only – no third-party or cloud SDKs. Unwraps the API's
 * `{ data, meta }` envelope and turns `{ error }` responses into ApiError.
 * Contract source of truth: the OpenAPI document served at /api/docs/openapi.json.
 */
import type { ReportSummary, ViolationCategory } from '@trafik-gozu/shared-types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Stable machine-readable code from the API, e.g. VALIDATION_FAILED, REPORT_NOT_FOUND. */
    public readonly code: string = 'UNKNOWN',
    public readonly correlationId?: string,
    public readonly details?: { field?: string; message: string }[],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiClientOptions {
  /** Server root, e.g. http://localhost:8080 (the client appends /api/v1). */
  baseUrl: string;
  /** Returns a valid access token (may refresh first). Tokens are never persisted by this module. */
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>;
  /**
   * Called once when the API answers 401 TOKEN_EXPIRED. Should refresh the session and resolve
   * true if the request may be retried with a new token (getAccessToken is called again).
   */
  onTokenExpired?: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface PageMeta {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  correlationId: string;
}

export interface Page<T> {
  items: T[];
  meta: PageMeta;
}

export interface ListReportsParams {
  page?: number;
  pageSize?: number;
  status?: ReportSummary['status'];
  category?: ReportSummary['category'];
}

export interface Me {
  id: string;
  email: string;
  fullName: string;
  roles: ('CITIZEN' | 'REVIEWER' | 'ADMIN')[];
  identityProvider: string | null;
  emailVerified: boolean;
}

export interface EvidenceMetadata {
  kind: 'photo' | 'video';
  mimeType: string;
  sizeBytes: number;
  /** SHA-256 (hex) of the original file, computed on the device. */
  sha256: string;
  capturedAt?: string;
  durationSeconds?: number;
  /** Device file name (informational). */
  originalFilename?: string;
}

export interface CreateReportInput {
  category: string;
  incidentAt: string;
  description?: string;
  location: {
    latitude: number;
    longitude: number;
    accuracyM?: number;
    /** Client-reported origin. The platform never verifies coordinates. */
    source?: 'device_gps' | 'manual';
    /** When the device obtained the fix (device clock). */
    capturedAt?: string;
    /** Android: the fix came from a mock-location provider. */
    mockProvider?: boolean;
    address?: string;
    city?: string;
    district?: string;
  };
  evidence: EvidenceMetadata[];
}

export interface ReportEvidence {
  id: string;
  kind: 'photo' | 'video';
  status: 'pending_upload' | 'uploaded' | 'rejected';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  verified: boolean;
  /** API-proxied upload (fallback) – only while pending. */
  uploadPath: string | null;
  /** POST target for a presigned direct-upload authorization – only while pending. */
  uploadsPath?: string | null;
  durationSeconds?: number | null;
  capturedUtcOffsetMinutes?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  processingStatus?: 'pending' | 'processing' | 'ready' | 'failed';
  thumbnailAvailable?: boolean;
}

/** Controlled upload reference with short-lived presigned URL(s) for direct upload to object storage. */
export interface UploadAuthorization {
  uploadId: string;
  evidenceId: string;
  mode: 'single' | 'multipart' | 'proxy';
  status: 'authorized' | 'verifying' | 'verified' | 'failed' | 'aborted' | 'expired';
  method: 'PUT';
  url: string | null;
  headers: Record<string, string>;
  partSize: number | null;
  partCount: number | null;
  /** Parts still to upload, each with its own presigned URL. */
  parts: { partNumber: number; sizeBytes: number; url: string }[];
  uploadedParts: { partNumber: number; sizeBytes: number }[];
  expiresAt: string;
  urlExpiresAt: string | null;
  completePath: string;
  failureCode: string | null;
}

export interface EvidenceDownload {
  url: string;
  expiresAt: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface ReportDetail extends ReportSummary {
  categoryLabel: string;
  incidentUtcOffsetMinutes?: number | null;
  createdAt?: string;
  description: string | null;
  evidence: ReportEvidence[];
}

export interface ApiClient {
  me(): Promise<Me>;
  listCategories(): Promise<ViolationCategory[]>;
  /** Creates a DRAFT. Re-sending the same idempotencyKey returns the same report (never a duplicate). */
  createReport(input: CreateReportInput, idempotencyKey: string): Promise<ReportDetail>;
  getReport(id: string): Promise<ReportDetail>;
  /** DRAFT → SUBMITTED. Idempotent. */
  submitReport(id: string): Promise<ReportDetail>;
  /** Cancels a DRAFT on the server. */
  cancelReport(id: string): Promise<void>;
  /** Absolute URL for an evidence upload path returned by the API. */
  absoluteUrl(path: string): string;
  /** Requests a presigned direct upload for one evidence item (supersedes earlier authorizations). */
  authorizeUpload(reportId: string, evidenceId: string): Promise<UploadAuthorization>;
  /** Upload state for resuming: stored parts + fresh URLs for missing parts. */
  getUpload(reportId: string, evidenceId: string, uploadId: string): Promise<UploadAuthorization>;
  /** Server verifies the uploaded bytes and records the evidence. Idempotent. */
  completeUpload(reportId: string, evidenceId: string, uploadId: string): Promise<ReportEvidence>;
  abortUpload(reportId: string, evidenceId: string, uploadId: string): Promise<void>;
  addEvidence(reportId: string, evidence: EvidenceMetadata): Promise<ReportEvidence>;
  removeEvidence(reportId: string, evidenceId: string): Promise<void>;
  /** Short-lived, audited download URL for the verified original. */
  getEvidenceDownloadUrl(reportId: string, evidenceId: string): Promise<EvidenceDownload>;
  getEvidenceThumbnailUrl(reportId: string, evidenceId: string): Promise<EvidenceDownload>;
  listReports(params?: ListReportsParams): Promise<Page<ReportSummary>>;
  getHealth(): Promise<{ status: 'ok' | 'error' }>;
}

export const API_PREFIX = '/api/v1';

const evidencePath = (reportId: string, evidenceId: string) => `/reports/${encodeURIComponent(reportId)}/evidence/${encodeURIComponent(evidenceId)}`;

export function createApiClient(options: ApiClientOptions): ApiClient {
  const { baseUrl, getAccessToken, onTokenExpired, fetchImpl = fetch, timeoutMs = 15_000 } = options;
  const root = baseUrl.replace(/\/+$/, '') + API_PREFIX;

  async function request<T>(path: string, init: RequestInit = {}, retried = false): Promise<{ data: T; meta: Record<string, unknown> }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    };
    const token = await getAccessToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;

    try {
      const res = await fetchImpl(`${root}${path}`, { ...init, headers, signal: controller.signal });
      if (res.status === 204) return { data: undefined as T, meta: {} };
      const body = (await res.json().catch(() => undefined)) as
        | { data?: T; meta?: Record<string, unknown>; error?: { code: string; message: string; details?: [] } }
        | undefined;
      if (res.status === 401 && body?.error?.code === 'TOKEN_EXPIRED' && !retried && onTokenExpired) {
        clearTimeout(timer);
        if (await onTokenExpired()) return request<T>(path, init, true);
      }
      if (!res.ok || !body || body.error) {
        throw new ApiError(
          res.status,
          body?.error?.message ?? `İstek başarısız oldu (${res.status}).`,
          body?.error?.code,
          body?.meta?.correlationId as string | undefined,
          body?.error?.details,
        );
      }
      return { data: body.data as T, meta: body.meta ?? {} };
    } finally {
      clearTimeout(timer);
    }
  }

  const json = (body: unknown, extra: Record<string, string> = {}): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(body),
  });

  return {
    async listCategories() {
      return (await request<ViolationCategory[]>('/categories')).data;
    },
    async createReport(input, idempotencyKey) {
      return (await request<ReportDetail>('/reports', json(input, { 'Idempotency-Key': idempotencyKey }))).data;
    },
    async getReport(id) {
      return (await request<ReportDetail>(`/reports/${encodeURIComponent(id)}`)).data;
    },
    async submitReport(id) {
      return (await request<ReportDetail>(`/reports/${encodeURIComponent(id)}/submit`, { method: 'POST' })).data;
    },
    async cancelReport(id) {
      await request<void>(`/reports/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    absoluteUrl(path) {
      return baseUrl.replace(/\/+$/, '') + path;
    },
    async authorizeUpload(reportId, evidenceId) {
      return (await request<UploadAuthorization>(`${evidencePath(reportId, evidenceId)}/uploads`, { method: 'POST' })).data;
    },
    async getUpload(reportId, evidenceId, uploadId) {
      return (await request<UploadAuthorization>(`${evidencePath(reportId, evidenceId)}/uploads/${encodeURIComponent(uploadId)}`)).data;
    },
    async completeUpload(reportId, evidenceId, uploadId) {
      return (await request<ReportEvidence>(`${evidencePath(reportId, evidenceId)}/uploads/${encodeURIComponent(uploadId)}/complete`, { method: 'POST' })).data;
    },
    async abortUpload(reportId, evidenceId, uploadId) {
      await request<void>(`${evidencePath(reportId, evidenceId)}/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' });
    },
    async addEvidence(reportId, evidence) {
      return (await request<ReportEvidence>(`/reports/${encodeURIComponent(reportId)}/evidence`, json(evidence))).data;
    },
    async removeEvidence(reportId, evidenceId) {
      await request<void>(evidencePath(reportId, evidenceId), { method: 'DELETE' });
    },
    async getEvidenceDownloadUrl(reportId, evidenceId) {
      return (await request<EvidenceDownload>(`${evidencePath(reportId, evidenceId)}/download-url`)).data;
    },
    async getEvidenceThumbnailUrl(reportId, evidenceId) {
      return (await request<EvidenceDownload>(`${evidencePath(reportId, evidenceId)}/thumbnail-url`)).data;
    },
    async me() {
      return (await request<Me>('/me')).data;
    },
    async listReports(params = {}) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
      const { data, meta } = await request<ReportSummary[]>(`/reports${qs.size ? `?${qs}` : ''}`);
      return { items: data, meta: meta as unknown as PageMeta };
    },
    async getHealth() {
      return (await request<{ status: 'ok' | 'error' }>('/health')).data;
    },
  };
}

import { ApiError, type ApiClient, type CreateReportInput, type EvidenceMetadata, type ReportDetail, type UploadAuthorization } from '@trafik-gozu/api-client';
import { buildLocationInput, type ReportLocationInput } from './locationPayload';
import { deviceTimeZone } from './time';
import { incidentAtOf, type DraftEvidence, type ReportDraft, type SubmissionErrorCode, type SubmissionState } from './types';

/**
 * Submission engine (framework-free, dependency-injected → unit-testable).
 *
 *   1. create DRAFT on the server  (Idempotency-Key persisted locally → retries never duplicate)
 *   2. upload each original file DIRECTLY to object storage (Phase 5, ADR-0011):
 *        authorize → PUT bytes to short-lived presigned URL(s) → complete (server verifies SHA-256,
 *        size, file type, video length). Large files go in parts; the upload reference is persisted,
 *        so after an interruption only the missing parts are sent.               – skipped if done
 *   3. submit                      (idempotent)                              → tracking code
 *
 * Progress is persisted after every step, so a network interruption or an app restart resumes
 * exactly where it stopped. Concurrent calls for the same draft share ONE run (double taps).
 */
export interface UploadResult {
  status: number;
  body: string;
}

export interface PutRange {
  /** First byte of the file to send. */
  offset: number;
  /** Number of bytes to send (whole file when offset 0 and length = file size). */
  length: number;
  fileSize: number;
  headers: Record<string, string>;
}

export interface SubmissionDeps {
  api: Pick<ApiClient, 'createReport' | 'getReport' | 'submitReport' | 'addEvidence' | 'removeEvidence' | 'authorizeUpload' | 'getUpload' | 'completeUpload'>;
  /**
   * PUT bytes of the local file UNCHANGED to a presigned storage URL (no Authorization header –
   * the URL is the only credential). Rejects on connectivity errors.
   */
  putBytes(fileUri: string, url: string, range: PutRange, onProgress: (sentBytes: number) => void): Promise<UploadResult>;
  /** Persists the draft (submission state + evidence progress). Must be durable. */
  persist(draftId: string, submission: SubmissionState, evidence: DraftEvidence[]): Promise<ReportDraft>;
  fileExists(uri: string): boolean;
  newIdempotencyKey(): string;
  now?(): string;
  /**
   * Pauses (in ms) between automatic retries of a TRANSIENT failure (lost connection, 429/502/503/504). Empty/absent = no
   * automatic retry. Every retried call is idempotent: create (Idempotency-Key), PUT to a presigned URL (same bytes, same key),
   * complete/submit (idempotent on the server), reads.
   */
  retryDelaysMs?: readonly number[];
  sleep?(ms: number): Promise<void>;
}

export interface SubmissionProgress {
  phase: 'creating' | 'uploading' | 'submitting';
  uploadedBytes: number;
  totalBytes: number;
  currentFile?: number;
  fileCount: number;
}

export class SubmissionError extends Error {
  constructor(
    public readonly code: SubmissionErrorCode,
    message: string,
    public readonly details?: { field?: string; message: string }[],
  ) {
    super(message);
    this.name = 'SubmissionError';
  }
}

/** Network failures (no HTTP response) and "try again later" statuses are transient; everything else is final. */
export function isTransient(err: unknown): boolean {
  if (err instanceof SubmissionError) return false;
  if (err instanceof ApiError) return [408, 429, 502, 503, 504].includes(err.status);
  return true; // fetch/native upload rejected without a response
}

/** Runs `fn`, retrying transient failures after the pauses configured in `deps.retryDelaysMs`. */
export async function retrying<T>(deps: Pick<SubmissionDeps, 'retryDelaysMs' | 'sleep'>, fn: () => Promise<T>): Promise<T> {
  const delays = deps.retryDelaysMs ?? [];
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= delays.length || !isTransient(err)) throw err;
      await sleep(delays[attempt]!);
    }
  }
}

const inFlight = new Map<string, Promise<{ trackingCode: string; reportId: string }>>();

function evidenceMetadata(e: DraftEvidence): EvidenceMetadata {
  return {
    kind: e.kind,
    mimeType: e.mimeType,
    sizeBytes: e.sizeBytes,
    sha256: e.sha256,
    ...(e.capturedAt ? { capturedAt: e.capturedAt } : {}),
    ...(e.durationSeconds !== undefined ? { durationSeconds: Math.ceil(e.durationSeconds) } : {}),
  };
}

/** Single-flight wrapper: a second call while one is running returns the same promise. */
export function submitDraft(
  draft: ReportDraft,
  deps: SubmissionDeps,
  onProgress: (p: SubmissionProgress) => void = () => {},
): Promise<{ trackingCode: string; reportId: string }> {
  const running = inFlight.get(draft.id);
  if (running) return running;
  const run = runSubmission(draft, deps, onProgress).finally(() => inFlight.delete(draft.id));
  inFlight.set(draft.id, run);
  return run;
}

export function isSubmitting(draftId: string): boolean {
  return inFlight.has(draftId);
}

/**
 * Evidence may be changed until the report is submitted, as long as no upload is running – this
 * lets the user replace a file the server rejected. The next submission attempt reconciles the
 * server-side draft with the local list. Description and location stay locked once a server draft exists.
 */
export function canEditEvidence(draft: Pick<ReportDraft, 'id' | 'submission'>): boolean {
  return !draft.submission || (draft.submission.phase !== 'submitted' && !isSubmitting(draft.id));
}

async function runSubmission(
  draft: ReportDraft,
  deps: SubmissionDeps,
  onProgress: (p: SubmissionProgress) => void,
): Promise<{ trackingCode: string; reportId: string }> {
  const now = deps.now ?? (() => new Date().toISOString());
  let evidence = draft.evidence.map((e) => ({ ...e }));
  let state: SubmissionState = draft.submission ?? { idempotencyKey: deps.newIdempotencyKey(), phase: 'creating', updatedAt: now() };
  const totalBytes = evidence.reduce((n, e) => n + e.sizeBytes, 0);
  const uploadedBytes = () => evidence.filter((e) => e.uploaded).reduce((n, e) => n + e.sizeBytes, 0);
  const save = async (patch: Partial<SubmissionState>) => {
    state = { ...state, ...patch, updatedAt: now() };
    await deps.persist(draft.id, state, evidence);
  };

  try {
    if (state.phase === 'submitted' && state.trackingCode && state.serverReportId) {
      return { trackingCode: state.trackingCode, reportId: state.serverReportId };
    }
    for (const e of evidence) {
      if (!e.uploaded && !deps.fileExists(e.uri)) {
        throw new SubmissionError('file_missing', 'Kanıt dosyası cihazda bulunamadı. Lütfen kanıtı yeniden ekleyin.');
      }
    }

    // ---- 1. create (or re-sync after a restart) -------------------------------------------
    await save({ phase: 'creating', lastError: undefined, lastErrorMessage: undefined });
    onProgress({ phase: 'creating', uploadedBytes: uploadedBytes(), totalBytes, fileCount: evidence.length });
    let report: ReportDetail;
    if (state.serverReportId) {
      report = await retrying(deps, () => deps.api.getReport(state.serverReportId!));
    } else {
      const timeZone = deviceTimeZone();
      // Phase 6 fields are not in api-client's CreateReportInput yet (TG-0039): extend the type, the body is serialised as is.
      const input: CreateReportInput & { location: ReportLocationInput; deviceTimezone?: string } = {
        category: draft.category,
        incidentAt: incidentAtOf(draft),
        ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
        // Provenance as REPORTED by the device; the platform never verifies it (docs/location/gps-and-time.md).
        location: buildLocationInput(draft.location!),
        // IANA zone of the device when sending (supplementary; the offset inside incidentAt stays primary). Omitted if unknown.
        ...(timeZone ? { deviceTimezone: timeZone } : {}),
        evidence: evidence.map(evidenceMetadata),
      };
      report = await retrying(deps, () => deps.api.createReport(input, state.idempotencyKey));
    }
    // The user may have replaced files after an earlier attempt: make the server draft match.
    if (report.status === 'draft') report = await reconcileEvidence(deps, report, evidence);

    // Server is the source of truth for what is already uploaded.
    evidence = evidence.map((e) => {
      const remote = report.evidence.find((r) => r.sha256 === e.sha256);
      if (!remote) return e;
      const uploaded = remote.status === 'uploaded';
      return { ...e, serverEvidenceId: remote.id, uploaded, rejected: undefined, ...(uploaded ? { uploadId: undefined } : {}) };
    });
    await save({ serverReportId: report.id, trackingCode: report.trackingCode });

    if (report.status !== 'draft') {
      await save({ phase: 'submitted' });
      return { trackingCode: report.trackingCode, reportId: report.id };
    }

    // ---- 2. upload originals ---------------------------------------------------------------
    await save({ phase: 'uploading' });
    for (let i = 0; i < evidence.length; i++) {
      const e = evidence[i]!;
      if (e.uploaded) continue;
      if (!e.serverEvidenceId || !report.evidence.some((r) => r.id === e.serverEvidenceId)) {
        throw new SubmissionError('server', 'Sunucu kanıt kaydı bulunamadı.');
      }
      const base = uploadedBytes();
      const progress = (sent: number) =>
        onProgress({ phase: 'uploading', uploadedBytes: base + Math.min(sent, e.sizeBytes), totalBytes, currentFile: i + 1, fileCount: evidence.length });
      progress(0);
      try {
        await uploadEvidence(deps, report.id, e, progress, async (uploadId) => {
          evidence[i] = { ...evidence[i]!, uploadId };
          await save({});
        });
      } catch (err) {
        // Remember WHICH file was refused, so the user can replace exactly that one.
        if (err instanceof SubmissionError && (err.code === 'integrity' || err.code === 'rejected')) {
          evidence[i] = { ...evidence[i]!, rejected: err.code, uploadId: undefined };
        }
        throw err;
      }
      evidence[i] = { ...evidence[i]!, uploaded: true, uploadId: undefined };
      await save({});
    }

    // ---- 3. submit ---------------------------------------------------------------------------
    await save({ phase: 'submitting' });
    onProgress({ phase: 'submitting', uploadedBytes: totalBytes, totalBytes, fileCount: evidence.length });
    const submitted = await retrying(deps, () => deps.api.submitReport(report.id));
    await save({ phase: 'submitted', trackingCode: submitted.trackingCode });
    return { trackingCode: submitted.trackingCode, reportId: submitted.id };
  } catch (err) {
    const e = toSubmissionError(err);
    // A server-side draft that no longer exists (e.g. cancelled elsewhere) → start fresh next time.
    const reset = err instanceof ApiError && err.status === 404 ? { serverReportId: undefined, idempotencyKey: deps.newIdempotencyKey() } : {};
    if (reset.idempotencyKey) evidence = evidence.map(({ serverEvidenceId: _s, uploaded: _u, ...rest }) => rest);
    await save({ phase: 'failed', lastError: e.code, lastErrorMessage: e.message, ...reset }).catch(() => undefined);
    throw e;
  }
}

/**
 * Makes the server-side DRAFT list equal to the local list: evidence the user removed locally is
 * removed on the server, evidence added after the draft was created is added. Matching is by SHA-256.
 */
async function reconcileEvidence(deps: SubmissionDeps, report: ReportDetail, local: DraftEvidence[]): Promise<ReportDetail> {
  const keep = new Set(local.map((e) => e.sha256));
  let remote = [...report.evidence];
  for (const r of report.evidence) {
    if (keep.has(r.sha256)) continue;
    await deps.api.removeEvidence(report.id, r.id);
    remote = remote.filter((x) => x.id !== r.id);
  }
  for (const e of local) {
    if (remote.some((r) => r.sha256 === e.sha256)) continue;
    remote.push(await deps.api.addEvidence(report.id, evidenceMetadata(e)));
  }
  return { ...report, evidence: remote };
}

/** Max authorize/resume rounds per file (expired URLs, superseded or expired upload references). */
const MAX_UPLOAD_ROUNDS = 3;

/**
 * Uploads one evidence file directly to storage and has the server verify it. Resumes a persisted
 * upload reference when possible (only missing multipart parts are sent again).
 */
async function uploadEvidence(
  deps: SubmissionDeps,
  reportId: string,
  e: DraftEvidence,
  onProgress: (sentBytes: number) => void,
  remember: (uploadId: string) => Promise<void>,
): Promise<void> {
  const evidenceId = e.serverEvidenceId!;
  let auth = e.uploadId ? await resumable(deps, reportId, evidenceId, e.uploadId) : undefined;

  for (let round = 0; round < MAX_UPLOAD_ROUNDS; round++) {
    if (!auth) {
      auth = await retrying(deps, () => deps.api.authorizeUpload(reportId, evidenceId));
      await remember(auth.uploadId);
    }
    const sent = await sendBytes(deps, e, auth, onProgress);
    if (sent === 'url_expired') {
      auth = await resumable(deps, reportId, evidenceId, auth.uploadId); // fresh URLs, same reference
      continue;
    }
    try {
      await retrying(deps, () => deps.api.completeUpload(reportId, evidenceId, auth!.uploadId));
      return;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UPLOAD_INCOMPLETE') {
        auth = await resumable(deps, reportId, evidenceId, auth.uploadId);
        continue;
      }
      if (err instanceof ApiError && (err.status === 410 || err.code === 'UPLOAD_NOT_FOUND')) {
        auth = undefined; // expired/superseded → new authorization
        continue;
      }
      throw rejectionError(err);
    }
  }
  throw new SubmissionError('network', 'Yükleme tamamlanamadı. Lütfen bağlantınızı kontrol edip tekrar deneyin.');
}

/** Current state of a known upload reference, or undefined if a new authorization is needed. */
async function resumable(deps: SubmissionDeps, reportId: string, evidenceId: string, uploadId: string): Promise<UploadAuthorization | undefined> {
  try {
    const auth = await retrying(deps, () => deps.api.getUpload(reportId, evidenceId, uploadId));
    return auth.status === 'authorized' ? auth : undefined;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return undefined;
    throw err;
  }
}

async function sendBytes(
  deps: SubmissionDeps,
  e: DraftEvidence,
  auth: UploadAuthorization,
  onProgress: (sentBytes: number) => void,
): Promise<'done' | 'url_expired'> {
  const check = (res: UploadResult): 'ok' | 'url_expired' => {
    if (res.status >= 200 && res.status < 300) return 'ok';
    // Storage answers 403 for expired signatures → ask the API for fresh URLs.
    if (res.status === 403) return 'url_expired';
    if (res.status === 413) throw new SubmissionError('rejected', 'Dosya izin verilen boyutu aşıyor.');
    if (res.status >= 500) throw new SubmissionError('server', 'Depolama sunucusu şu anda yanıt veremiyor. Lütfen daha sonra tekrar deneyin.');
    throw new SubmissionError('server', `Yükleme reddedildi (${res.status}).`);
  };

  if (auth.mode === 'single') {
    if (!auth.url) return 'url_expired';
    const res = await putRetrying(deps, e.uri, auth.url, { offset: 0, length: e.sizeBytes, fileSize: e.sizeBytes, headers: auth.headers }, onProgress);
    return check(res) === 'ok' ? 'done' : 'url_expired';
  }

  let done = auth.uploadedParts.reduce((n, p) => n + p.sizeBytes, 0);
  onProgress(done);
  for (const part of auth.parts) {
    const offset = (part.partNumber - 1) * auth.partSize!;
    const res = await putRetrying(deps, e.uri, part.url, { offset, length: part.sizeBytes, fileSize: e.sizeBytes, headers: {} }, (sent) =>
      onProgress(done + Math.min(sent, part.sizeBytes)),
    );
    if (check(res) === 'url_expired') return 'url_expired';
    done += part.sizeBytes;
    onProgress(done);
  }
  return 'done';
}

/** A PUT to storage: a thrown error or a 5xx/408/429 answer is transient and retried; 403 (expired URL) is NOT – the caller refreshes the URL. */
async function putRetrying(deps: SubmissionDeps, uri: string, url: string, range: PutRange, onProgress: (sent: number) => void): Promise<UploadResult> {
  return retrying(deps, async () => {
    const res = await deps.putBytes(uri, url, range, onProgress);
    if (res.status === 408 || res.status === 429 || res.status >= 500) throw new ApiError(res.status === 429 ? 429 : 503, `storage answered ${res.status}`, 'STORAGE_TRANSIENT');
    return res;
  }).catch((err) => {
    // out of retries on a 5xx/429: hand the final status to the normal status handling
    if (err instanceof ApiError && err.code === 'STORAGE_TRANSIENT') return { status: err.status === 429 ? 429 : 503, body: '' };
    throw err;
  });
}

function rejectionError(err: unknown): SubmissionError {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'EVIDENCE_INTEGRITY_FAILED':
        return new SubmissionError('integrity', 'Dosya, eklendiği andan sonra değişmiş görünüyor. Lütfen kanıtı yeniden ekleyin.');
      case 'EVIDENCE_TYPE_MISMATCH':
        return new SubmissionError('rejected', 'Dosya türü desteklenmiyor veya dosya bozuk. Lütfen kanıtı yeniden ekleyin.');
      case 'EVIDENCE_DURATION_EXCEEDED':
        return new SubmissionError('rejected', 'Video izin verilen süreden uzun. Lütfen daha kısa bir video ekleyin.');
      case 'EVIDENCE_UNREADABLE':
        return new SubmissionError('rejected', 'Video dosyası okunamadı. Lütfen videoyu yeniden ekleyin.');
      default:
        break;
    }
  }
  return toSubmissionError(err);
}

export function toSubmissionError(err: unknown): SubmissionError {
  if (err instanceof SubmissionError) return err;
  if (err instanceof ApiError) {
    if (err.status === 401) return new SubmissionError('auth', 'Oturumunuzun süresi doldu. Lütfen tekrar giriş yapın.');
    if (err.status === 400 || err.status === 422) {
      return new SubmissionError('validation', 'Bildirim doğrulanamadı. Lütfen bilgileri kontrol edin.', err.details);
    }
    if (err.status === 429) return new SubmissionError('server', 'Çok fazla istek gönderildi. Lütfen bir dakika sonra tekrar deneyin.');
    if (err.status === 409) return new SubmissionError('conflict', 'Bu bildirim başka bir gönderimle çakıştı. Lütfen tekrar deneyin.');
    if (err.status >= 500) return new SubmissionError('server', 'Sunucu şu anda yanıt veremiyor. Lütfen daha sonra tekrar deneyin.');
    return new SubmissionError('server', err.message);
  }
  // fetch / upload rejections without an HTTP response = connectivity problem
  return new SubmissionError('network', 'Bağlantı kesildi. Yüklenen dosyalar korunuyor; kaldığınız yerden devam edebilirsiniz.');
}

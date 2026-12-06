/**
 * Submission engine: create → upload originals DIRECTLY to storage (presigned single PUT or
 * multipart parts, progress) → complete (server verification) → submit, against a fake server that
 * mirrors the API + storage rules (idempotency key, upload references, expiring URLs, SHA-256
 * verification, idempotent submit). Persistence goes through the real draft store + file storage,
 * so "application restart" is realistic.
 */
import { createHash, randomUUID } from 'node:crypto';
import * as FileSystem from 'expo-file-system';
import { ApiError, type CreateReportInput, type ReportDetail, type UploadAuthorization } from '@trafik-gozu/api-client';
import { fileDraftStorage } from '@/features/report/draftStorage';
import { useDraftStore } from '@/features/report/draftStore';
import { canEditEvidence, isSubmitting, submitDraft, type PutRange, type SubmissionDeps, type SubmissionProgress } from '@/features/report/submission';
import type { ReportDraft } from '@/features/report/types';

const fs = (FileSystem as unknown as { __fs: { files: Map<string, Uint8Array> } }).__fs;
const RULES = { code: 'illegal_parking', minEvidence: 1, maxEvidence: 5, allowedMediaKinds: ['photo', 'video'] as ('photo' | 'video')[], maxVideoSeconds: 60 };
const initial = useDraftStore.getState();
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

type Ev = ReportDetail['evidence'][number];
interface Upload {
  id: string;
  evidenceId: string;
  reportId: string;
  mode: 'single' | 'multipart';
  status: UploadAuthorization['status'];
  partSize: number | null;
  partCount: number | null;
  single?: Uint8Array;
  parts: Map<number, Uint8Array>;
}

/** In-memory stand-in for the API and the storage gateway (same semantics as services/api). */
class FakeServer {
  reports = new Map<string, ReportDetail & { key: string }>();
  uploads = new Map<string, Upload>();
  stored = new Map<string, string>(); // evidenceId → sha256 of verified bytes
  createCalls = 0;
  submitCalls = 0;
  authorizeCalls = 0;
  putCalls = 0;
  putHeaders: Record<string, string>[] = [];
  offline = false;
  /** Fail the N-th PUT (1-based) with a network error mid-transfer. */
  dropPut: number | null = null;
  corruptNextPut = false;
  /** URLs issued before this counter value are "expired" (storage answers 403). */
  urlEpoch = 0;
  completeError: ApiError | null = null;
  addCalls = 0;
  removeCalls = 0;
  constructor(public partSize = 1500) {}
  private seq = 0;

  private net() {
    if (this.offline) throw new TypeError('Network request failed');
  }
  private clone<T>(r: T): T {
    return structuredClone(r);
  }
  private view(u: Upload): UploadAuthorization {
    const ev = this.findEvidence(u.evidenceId);
    const active = u.status === 'authorized';
    const url = (part?: number) => `https://storage.test/uploads/${u.id}?epoch=${this.urlEpoch}${part ? `&partNumber=${part}` : ''}`;
    const missing: UploadAuthorization['parts'] = [];
    if (active && u.mode === 'multipart') {
      for (let p = 1; p <= u.partCount!; p++) {
        if (!u.parts.has(p)) missing.push({ partNumber: p, sizeBytes: p < u.partCount! ? u.partSize! : ev.sizeBytes - (u.partCount! - 1) * u.partSize!, url: url(p) });
      }
    }
    return {
      uploadId: u.id,
      evidenceId: u.evidenceId,
      mode: u.mode,
      status: u.status,
      method: 'PUT',
      url: active && u.mode === 'single' ? url() : null,
      headers: u.mode === 'single' ? { 'Content-Type': ev.mimeType } : {},
      partSize: u.partSize,
      partCount: u.partCount,
      parts: missing,
      uploadedParts: [...u.parts.entries()].map(([partNumber, b]) => ({ partNumber, sizeBytes: b.length })),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      urlExpiresAt: active ? new Date(Date.now() + 900_000).toISOString() : null,
      completePath: `/api/v1/reports/${u.reportId}/evidence/${u.evidenceId}/uploads/${u.id}/complete`,
      failureCode: null,
    };
  }
  findEvidence(id: string): Ev {
    for (const r of this.reports.values()) {
      const e = r.evidence.find((x) => x.id === id);
      if (e) return e;
    }
    throw new ApiError(404, 'not found', 'NOT_FOUND');
  }

  api: SubmissionDeps['api'] = {
    createReport: async (input: CreateReportInput, key: string) => {
      this.net();
      this.createCalls += 1;
      const existing = [...this.reports.values()].find((r) => r.key === key);
      if (existing) return this.clone(existing);
      if (input.evidence.length === 0) throw new ApiError(400, 'Request validation failed.', 'VALIDATION_FAILED', 'c', [{ field: 'evidence', message: 'at least 1' }]);
      const id = randomUUID();
      const report = {
        id,
        key,
        trackingCode: `TG-2026-${String(++this.seq).padStart(6, '0')}`,
        category: input.category,
        categoryLabel: 'Yanlış Park',
        status: 'draft' as const,
        incidentAt: input.incidentAt,
        submittedAt: null,
        description: input.description ?? null,
        evidence: input.evidence.map((e) => {
          const eid = randomUUID();
          return { id: eid, kind: e.kind, status: 'pending_upload' as const, mimeType: e.mimeType, sizeBytes: e.sizeBytes, sha256: e.sha256, verified: false, uploadPath: null, uploadsPath: `/x/${eid}/uploads` };
        }),
      };
      this.reports.set(id, report);
      return this.clone(report);
    },
    getReport: async (id: string) => {
      this.net();
      const r = this.reports.get(id);
      if (!r) throw new ApiError(404, 'Report not found', 'REPORT_NOT_FOUND');
      return this.clone(r);
    },
    submitReport: async (id: string) => {
      this.net();
      this.submitCalls += 1;
      const r = this.reports.get(id)!;
      if (r.status === 'draft') {
        if (r.evidence.some((e) => e.status !== 'uploaded')) throw new ApiError(422, 'incomplete', 'EVIDENCE_INCOMPLETE');
        r.status = 'submitted' as never;
        r.submittedAt = new Date().toISOString();
      }
      return this.clone(r);
    },
    addEvidence: async (reportId: string, meta: CreateReportInput['evidence'][number]) => {
      this.net();
      this.addCalls += 1;
      const r = this.reports.get(reportId)!;
      const ev = { id: randomUUID(), kind: meta.kind, status: 'pending_upload' as const, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes, sha256: meta.sha256, verified: false, uploadPath: null, uploadsPath: null };
      r.evidence.push(ev);
      return this.clone(ev);
    },
    removeEvidence: async (reportId: string, evidenceId: string) => {
      this.net();
      this.removeCalls += 1;
      const r = this.reports.get(reportId)!;
      r.evidence = r.evidence.filter((e) => e.id !== evidenceId);
    },
    authorizeUpload: async (reportId: string, evidenceId: string) => {
      this.net();
      this.authorizeCalls += 1;
      if (!this.reports.has(reportId)) throw new ApiError(404, 'Report not found', 'REPORT_NOT_FOUND');
      const ev = this.findEvidence(evidenceId);
      if (ev.status === 'uploaded') throw new ApiError(409, 'already', 'EVIDENCE_ALREADY_UPLOADED');
      for (const u of this.uploads.values()) if (u.evidenceId === evidenceId && u.status === 'authorized') u.status = 'aborted';
      const multipart = ev.sizeBytes > this.partSize;
      const u: Upload = {
        id: randomUUID(),
        evidenceId,
        reportId,
        mode: multipart ? 'multipart' : 'single',
        status: 'authorized',
        partSize: multipart ? this.partSize : null,
        partCount: multipart ? Math.ceil(ev.sizeBytes / this.partSize) : null,
        parts: new Map(),
      };
      this.uploads.set(u.id, u);
      return this.view(u);
    },
    getUpload: async (_reportId: string, _evidenceId: string, uploadId: string) => {
      this.net();
      const u = this.uploads.get(uploadId);
      if (!u) throw new ApiError(404, 'not found', 'UPLOAD_NOT_FOUND');
      return this.view(u);
    },
    completeUpload: async (_reportId: string, evidenceId: string, uploadId: string) => {
      this.net();
      if (this.completeError) {
        const e = this.completeError;
        this.completeError = null;
        throw e;
      }
      const u = this.uploads.get(uploadId)!;
      const ev = this.findEvidence(evidenceId);
      if (ev.status === 'uploaded') return this.clone(ev);
      if (u.status !== 'authorized') throw new ApiError(410, 'gone', 'UPLOAD_EXPIRED');
      let bytes: Uint8Array;
      if (u.mode === 'single') {
        if (!u.single) throw new ApiError(422, 'incomplete', 'UPLOAD_INCOMPLETE');
        bytes = u.single;
      } else {
        const missing = Array.from({ length: u.partCount! }, (_, i) => i + 1).filter((p) => !u.parts.has(p));
        if (missing.length) throw new ApiError(422, 'incomplete', 'UPLOAD_INCOMPLETE', 'c', missing.map((p) => ({ field: `parts.${p}`, message: 'not uploaded' })));
        bytes = new Uint8Array(Buffer.concat([...u.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => Buffer.from(b))));
      }
      if (bytes.length !== ev.sizeBytes || sha(bytes) !== ev.sha256) {
        u.status = 'failed';
        throw new ApiError(422, 'integrity', 'EVIDENCE_INTEGRITY_FAILED');
      }
      u.status = 'verified';
      this.stored.set(ev.id, sha(bytes));
      ev.status = 'uploaded' as never;
      ev.verified = true;
      return this.clone(ev);
    },
  };

  /** The storage gateway: presigned PUTs only. */
  putBytes: SubmissionDeps['putBytes'] = async (fileUri: string, url: string, range: PutRange, onProgress) => {
    this.net();
    this.putCalls += 1;
    this.putHeaders.push(range.headers);
    const file = fs.files.get(fileUri);
    if (!file) throw new Error('file missing');
    const m = /uploads\/([^?]+)\?epoch=(\d+)(?:&partNumber=(\d+))?/.exec(url)!;
    const u = this.uploads.get(m[1]!)!;
    if (Number(m[2]) < this.urlEpoch) return { status: 403, body: '<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>' };
    if (u.status !== 'authorized') return { status: 404, body: '<Error><Code>NoSuchUpload</Code></Error>' };
    let body = file.slice(range.offset, range.offset + range.length);
    onProgress(Math.floor(body.length / 2));
    if (this.dropPut === this.putCalls) throw new TypeError('Network request failed'); // connection lost mid-transfer
    if (this.corruptNextPut) {
      body = new Uint8Array([...body].reverse());
      this.corruptNextPut = false;
    }
    onProgress(body.length);
    if (m[3]) u.parts.set(Number(m[3]), body);
    else u.single = body;
    return { status: 200, body: '' };
  };
}

let server: FakeServer;
let deps: SubmissionDeps;

function file(name: string, size = 3000): string {
  const uri = `file:///cache/${name}`;
  fs.files.set(uri, new Uint8Array(Array.from({ length: size }, (_, i) => (i * 7 + name.length * 13) % 256)));
  return uri;
}

async function readyDraft(sizes: number[] = [1000, 1200], extra: { fileName?: string } = {}): Promise<ReportDraft> {
  const s = useDraftStore.getState();
  const d = await s.createDraft({ ownerSub: 'kc-1', category: 'illegal_parking', categoryLabel: 'Yanlış Park', rules: RULES });
  await s.addEvidence(
    d.id,
    sizes.map((size, i) => ({
      uri: file(`ev-${i}-${size}.jpg`, size),
      kind: 'photo' as const,
      mimeType: 'image/jpeg',
      source: 'gallery' as const,
      capturedAt: new Date(Date.now() - 60_000).toISOString(),
      ...extra,
    })),
  );
  await s.setLocation(d.id, { latitude: 41, longitude: 29, accuracyM: 5, capturedAt: new Date().toISOString() });
  await s.setDescription(d.id, 'Kaldırıma park');
  return useDraftStore.getState().drafts[d.id]!;
}

const latest = (id: string) => useDraftStore.getState().drafts[id]!;
const total = (d: ReportDraft) => d.evidence.reduce((n, e) => n + e.sizeBytes, 0);

beforeEach(() => {
  useDraftStore.setState(initial, true);
  useDraftStore.getState().attach(fileDraftStorage);
  server = new FakeServer();
  deps = {
    api: server.api,
    putBytes: server.putBytes,
    persist: (id, sub, ev) => useDraftStore.getState().setSubmission(id, sub, ev),
    fileExists: (uri) => fs.files.has(uri),
    newIdempotencyKey: () => randomUUID(),
  };
});

describe('report submission (direct upload to storage)', () => {
  it('creates, uploads each original directly with progress, has it verified, submits and returns the tracking ID', async () => {
    const d = await readyDraft([1000, 1200]);
    const progress: SubmissionProgress[] = [];
    const res = await submitDraft(d, deps, (p) => progress.push(p));

    expect(res.trackingCode).toMatch(/^TG-2026-\d{6}$/);
    const report = server.reports.get(res.reportId)!;
    expect(report.status).toBe('submitted');
    // Verified bytes are exactly the local copies.
    for (const e of d.evidence) expect(server.stored.get(report.evidence.find((x) => x.sha256 === e.sha256)!.id)).toBe(e.sha256);
    expect(latest(d.id).submission).toMatchObject({ phase: 'submitted', trackingCode: res.trackingCode, serverReportId: res.reportId });
    expect(server.authorizeCalls).toBe(2);

    const phases = progress.map((p) => p.phase);
    expect(phases[0]).toBe('creating');
    expect(phases).toContain('uploading');
    expect(phases.at(-1)).toBe('submitting');
    const uploads = progress.filter((p) => p.phase === 'uploading').map((p) => p.uploadedBytes);
    expect(uploads).toEqual([...uploads].sort((a, b) => a - b)); // monotonic
    expect(Math.max(...uploads)).toBe(total(d));
  });

  it('never sends the access token to storage – only the presigned URL and the content type', async () => {
    const d = await readyDraft([1000]);
    await submitDraft(d, deps);
    expect(server.putHeaders).toEqual([{ 'Content-Type': 'image/jpeg' }]);
  });

  it('sends incident time, location, description and per-file metadata (incl. device SHA-256 and file name)', async () => {
    const d = await readyDraft([1000], { fileName: 'IMG_0042.JPG' });
    const spy = jest.spyOn(server.api, 'createReport');
    await submitDraft(d, deps);
    const [input, key] = spy.mock.calls[0]!;
    expect(key).toBe(latest(d.id).submission!.idempotencyKey);
    expect(input).toMatchObject({
      category: 'illegal_parking',
      description: 'Kaldırıma park',
      location: { latitude: 41, longitude: 29, accuracyM: 5 },
      incidentAt: d.evidence[0]!.capturedAt,
      evidence: [{ kind: 'photo', mimeType: 'image/jpeg', sizeBytes: d.evidence[0]!.sizeBytes, sha256: d.evidence[0]!.sha256, originalFilename: 'IMG_0042.JPG' }],
    });
  });

  it('large files are uploaded in parts (exact byte ranges) with continuous progress', async () => {
    const d = await readyDraft([4000]); // 3 parts of 1500/1500/1000
    const progress: number[] = [];
    await submitDraft(d, deps, (p) => p.phase === 'uploading' && progress.push(p.uploadedBytes));
    const u = [...server.uploads.values()][0]!;
    expect(u).toMatchObject({ mode: 'multipart', partCount: 3, status: 'verified' });
    expect([...u.parts.values()].map((b) => b.length)).toEqual([1500, 1500, 1000]);
    expect(server.putCalls).toBe(3);
    expect(server.putHeaders.every((h) => Object.keys(h).length === 0)).toBe(true);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(4000);
  });

  it('duplicate submission: concurrent taps share one run and create exactly one report', async () => {
    const d = await readyDraft([1000]);
    const [a, b, c] = await Promise.all([submitDraft(d, deps), submitDraft(d, deps), submitDraft(d, deps)]);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(server.createCalls).toBe(1);
    expect(server.submitCalls).toBe(1);
    expect(server.authorizeCalls).toBe(1);
    expect(server.reports.size).toBe(1);
    expect(isSubmitting(d.id)).toBe(false);
  });

  it('network interruption between files: retry resumes without re-uploading finished files', async () => {
    const d = await readyDraft([1000, 1100, 1200]);
    server.dropPut = 2; // 1st file OK, connection drops during the 2nd
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });

    const afterFail = latest(d.id);
    expect(afterFail.submission).toMatchObject({ phase: 'failed', lastError: 'network', serverReportId: expect.any(String) });
    expect(afterFail.evidence.filter((e) => e.uploaded)).toHaveLength(1);

    server.dropPut = null;
    const res = await submitDraft(afterFail, deps);
    expect(res.trackingCode).toBeTruthy();
    expect(server.createCalls).toBe(1); // no second report
    expect(server.putCalls).toBe(4); // 1 ok + 1 dropped + 2 remaining (the finished one is not re-sent)
    expect(server.reports.size).toBe(1);
  });

  it('interruption mid multipart upload: only the missing parts are sent again (same upload reference)', async () => {
    const d = await readyDraft([6000]); // 4 parts
    server.dropPut = 3; // parts 1–2 stored, connection lost during part 3
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });
    const uploadId = latest(d.id).evidence[0]!.uploadId;
    expect(uploadId).toBeTruthy(); // persisted on the device

    server.dropPut = null;
    await submitDraft(latest(d.id), deps);
    expect(server.authorizeCalls).toBe(1); // resumed, not re-authorized
    expect(server.putCalls).toBe(3 + 2); // parts 3 and 4 only
    expect(server.uploads.get(uploadId!)!.status).toBe('verified');
    expect(latest(d.id).evidence[0]).toMatchObject({ uploaded: true, uploadId: undefined });
  });

  it('application restart during a multipart upload: resumes from the device-stored upload reference', async () => {
    const d = await readyDraft([1000, 6000]);
    server.dropPut = 3; // file 1 done, file 2: part 1 done, drop on part 2
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });

    // Restart: fresh store, drafts reloaded from disk.
    useDraftStore.setState(initial, true);
    useDraftStore.getState().attach(fileDraftStorage);
    await useDraftStore.getState().hydrate();
    const restored = latest(d.id);
    expect(restored.submission?.serverReportId).toBeTruthy();
    expect(restored.evidence.map((e) => !!e.uploaded)).toEqual([true, false]);
    expect(restored.evidence[1]!.uploadId).toBeTruthy();

    server.dropPut = null;
    const getSpy = jest.spyOn(server.api, 'getReport');
    const res = await submitDraft(restored, deps);
    expect(getSpy).toHaveBeenCalledWith(restored.submission!.serverReportId); // re-synced, not re-created
    expect(server.createCalls).toBe(1);
    expect(server.authorizeCalls).toBe(2);
    expect(server.putCalls).toBe(3 + 3); // remaining parts 2, 3, 4 of file 2
    expect(server.reports.get(res.reportId)!.status).toBe('submitted');
  });

  it('expired presigned URLs (403 from storage) are refreshed automatically', async () => {
    const d = await readyDraft([4000]);
    const realGet = server.api.getUpload;
    server.urlEpoch = 0;
    const realAuth = server.api.authorizeUpload;
    server.api.authorizeUpload = async (...args) => {
      const a = await realAuth(...args);
      server.urlEpoch += 1; // URLs just issued are already expired when used
      return a;
    };
    const getSpy = jest.fn(realGet);
    server.api.getUpload = getSpy;
    await submitDraft(d, deps);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(server.authorizeCalls).toBe(1);
    expect([...server.uploads.values()][0]!.status).toBe('verified');
  });

  it('an expired/superseded upload reference (410) leads to a new authorization', async () => {
    const d = await readyDraft([1000]);
    server.completeError = new ApiError(410, 'gone', 'UPLOAD_EXPIRED');
    await submitDraft(d, deps);
    expect(server.authorizeCalls).toBe(2);
  });

  it('offline before anything was sent: fails with network; the next attempt reuses the same idempotency key', async () => {
    const d = await readyDraft([1000]);
    server.offline = true;
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });
    const key = latest(d.id).submission!.idempotencyKey;
    server.offline = false;
    const spy = jest.spyOn(server.api, 'createReport');
    await submitDraft(latest(d.id), deps);
    expect(spy.mock.calls[0]![1]).toBe(key);
  });

  it('restart after the server already accepted the submission: returns the tracking ID without re-submitting', async () => {
    const d = await readyDraft([1000]);
    const res = await submitDraft(d, deps);
    const submitCalls = server.submitCalls;
    const again = await submitDraft(latest(d.id), deps);
    expect(again).toEqual(res);
    expect(server.submitCalls).toBe(submitCalls);
  });

  it('integrity failure (file changed after it was added) is reported and nothing is submitted', async () => {
    const d = await readyDraft([1000]);
    server.corruptNextPut = true;
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'integrity' });
    expect([...server.reports.values()][0]!.status).toBe('draft');
  });

  it.each([
    ['EVIDENCE_TYPE_MISMATCH', /türü/],
    ['EVIDENCE_DURATION_EXCEEDED', /süreden uzun/],
    ['EVIDENCE_UNREADABLE', /okunamadı/],
  ])('server rejection %s is shown as a Turkish "rejected" error', async (code, text) => {
    const d = await readyDraft([1000]);
    server.completeError = new ApiError(422, 'rejected', code);
    const err = await submitDraft(d, deps).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'rejected', message: expect.stringMatching(text) });
  });

  it('validation errors from the API are surfaced with their details', async () => {
    const d = await readyDraft([1000]);
    const draft = { ...d, evidence: [] };
    await expect(submitDraft(draft, deps)).rejects.toMatchObject({ code: 'validation', details: [{ field: 'evidence', message: 'at least 1' }] });
  });

  it('a missing local file is detected before anything is sent', async () => {
    const d = await readyDraft([1000]);
    fs.files.delete(d.evidence[0]!.uri);
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'file_missing' });
    expect(server.createCalls).toBe(0);
  });

  it('server draft gone (404) → resets so the next attempt starts a fresh report with a new key', async () => {
    const d = await readyDraft([1000]);
    server.dropPut = 1;
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });
    const oldKey = latest(d.id).submission!.idempotencyKey;
    server.reports.clear(); // e.g. cancelled on another device
    await expect(submitDraft(latest(d.id), deps)).rejects.toBeTruthy();
    expect(latest(d.id).submission).toMatchObject({ serverReportId: undefined });
    expect(latest(d.id).submission!.idempotencyKey).not.toBe(oldKey);
    server.dropPut = null;
    const res = await submitDraft(latest(d.id), deps);
    expect(server.reports.get(res.reportId)!.status).toBe('submitted');
  });

  describe('replacing a file the server refused', () => {
    const rejectFirst = (code: string) => {
      server.completeError = new ApiError(422, 'refused', code);
    };

    it('marks exactly the refused file, lets the user replace it, then reconciles the server draft', async () => {
      const d = await readyDraft([1000, 1200]);
      rejectFirst('EVIDENCE_TYPE_MISMATCH');
      await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'rejected' });

      const failed = latest(d.id);
      expect(failed.submission).toMatchObject({ phase: 'failed', lastError: 'rejected' });
      expect(failed.evidence.map((e) => e.rejected)).toEqual(['rejected', undefined]);
      expect(canEditEvidence(failed)).toBe(true);

      // The user removes the refused file and adds another one (same screen as before submission).
      const store = useDraftStore.getState();
      await store.removeEvidence(d.id, failed.evidence[0]!.id);
      await store.addEvidence(d.id, [{ uri: file('replacement.jpg', 1700), kind: 'photo', mimeType: 'image/jpeg', source: 'gallery', capturedAt: new Date().toISOString() }]);
      const edited = latest(d.id);
      expect(edited.evidence).toHaveLength(2);
      expect(edited.evidence.some((e) => e.rejected)).toBe(false);

      const res = await submitDraft(edited, deps);
      const report = server.reports.get(res.reportId)!;
      expect(report.status).toBe('submitted');
      expect(server.createCalls).toBe(1); // same server draft, no duplicate report
      expect(server.removeCalls).toBe(1); // refused file removed on the server
      expect(server.addCalls).toBe(1); // replacement added
      expect(report.evidence).toHaveLength(2);
      expect(report.evidence.every((e) => e.status === 'uploaded' && e.verified)).toBe(true);
      expect(report.evidence.map((e) => e.sha256).sort()).toEqual(edited.evidence.map((e) => e.sha256).sort());
    });

    it('an integrity failure is marked the same way', async () => {
      const d = await readyDraft([1000]);
      server.corruptNextPut = true;
      await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'integrity' });
      expect(latest(d.id).evidence[0]!.rejected).toBe('integrity');
    });

    it('retrying without changes clears the mark and uploads the file again (no server clean-up needed)', async () => {
      const d = await readyDraft([1000]);
      rejectFirst('EVIDENCE_DURATION_EXCEEDED');
      await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'rejected' });
      await submitDraft(latest(d.id), deps);
      expect(server.removeCalls).toBe(0);
      expect(server.addCalls).toBe(0);
      expect(latest(d.id).submission).toMatchObject({ phase: 'submitted' });
    });

    it('evidence of a draft that was removed on the device but not yet on the server is cleaned up on resume', async () => {
      const d = await readyDraft([1000, 1100, 1200]);
      server.dropPut = 2; // file 1 uploaded, connection lost during file 2
      await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });
      const mid = latest(d.id);
      await useDraftStore.getState().removeEvidence(d.id, mid.evidence[1]!.id); // user drops the second file
      server.dropPut = null;
      const res = await submitDraft(latest(d.id), deps);
      expect(server.removeCalls).toBe(1);
      expect(server.reports.get(res.reportId)!.evidence).toHaveLength(2);
    });
  });

  describe('canEditEvidence', () => {
    it('is open before submission and after a failure, closed while uploading and once submitted', async () => {
      const d = await readyDraft([1000]);
      expect(canEditEvidence(d)).toBe(true);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const put = server.putBytes;
      deps.putBytes = async (...args) => {
        await gate;
        return put(...args);
      };
      const run = submitDraft(d, deps);
      await new Promise((r) => setTimeout(r, 20));
      expect(canEditEvidence(latest(d.id))).toBe(false); // an upload is running
      await expect(useDraftStore.getState().removeEvidence(d.id, d.evidence[0]!.id)).rejects.toThrow(/being submitted/);
      release();
      await run;
      expect(canEditEvidence(latest(d.id))).toBe(false); // submitted
    });
  });
});

describe('what is sent to the API (time zone and provenance are preserved, nothing is claimed as verified)', () => {
  it('sends the incident time with the camera\'s UTC offset, the evidence capture time with its offset, and the GPS provenance', async () => {
    const s = useDraftStore.getState();
    const d = await s.createDraft({ ownerSub: 'kc-1', category: 'illegal_parking', categoryLabel: 'Yanlış Park', rules: RULES });
    await s.addEvidence(d.id, [{ uri: file('tz.jpg', 900), kind: 'photo', mimeType: 'image/jpeg', source: 'gallery', capturedAt: '2026-12-01T09:15:00.000+03:00' }]);
    await s.setLocation(d.id, { latitude: 41.0082, longitude: 28.9784, accuracyM: 4.5, capturedAt: '2026-12-01T06:14:50.000Z', mocked: true });
    const draft = useDraftStore.getState().drafts[d.id]!;
    const spy = jest.spyOn(server.api, 'createReport');
    await submitDraft(draft, deps);
    const [input] = spy.mock.calls[0]!;
    expect(input.incidentAt).toBe('2026-12-01T09:15:00.000+03:00'); // NOT normalised to Z
    expect(input.evidence[0]!.capturedAt).toBe('2026-12-01T09:15:00.000+03:00');
    expect(input.location).toEqual({ latitude: 41.0082, longitude: 28.9784, accuracyM: 4.5, source: 'device_gps', capturedAt: '2026-12-01T06:14:50.000Z', mockProvider: true });
    expect(JSON.stringify(input)).not.toMatch(/verified|trusted/i);
  });

  it('omits the mock flag when the platform cannot tell (iOS), instead of inventing false', async () => {
    const s = useDraftStore.getState();
    const d = await s.createDraft({ ownerSub: 'kc-1', category: 'illegal_parking', categoryLabel: 'Yanlış Park', rules: RULES });
    await s.addEvidence(d.id, [{ uri: file('ios.jpg', 800), kind: 'photo', mimeType: 'image/jpeg', source: 'camera', capturedAt: new Date().toISOString() }]);
    await s.setLocation(d.id, { latitude: 41, longitude: 29, capturedAt: new Date().toISOString() });
    const spy = jest.spyOn(server.api, 'createReport');
    await submitDraft(useDraftStore.getState().drafts[d.id]!, deps);
    expect(spy.mock.calls[0]![0].location).not.toHaveProperty('mockProvider');
  });
});

describe('automatic retry of transient failures (idempotent calls only, bounded, with back-off)', () => {
  const sleeps: number[] = [];
  beforeEach(() => {
    sleeps.length = 0;
    deps = { ...deps, retryDelaysMs: [1000, 4000], sleep: async (ms) => void sleeps.push(ms) };
  });

  it('a lost connection during a file upload is retried transparently – the user never sees an error', async () => {
    const d = await readyDraft([1000]);
    server.dropPut = 1; // the first PUT dies mid-transfer
    const res = await submitDraft(d, deps);
    expect(res.trackingCode).toBeTruthy();
    expect(sleeps).toEqual([1000]); // one back-off pause
    expect(server.putCalls).toBe(2);
    expect(server.createCalls).toBe(1); // and no duplicate report
  });

  it('retries API calls as well (create / authorize / complete / submit) with growing pauses, then gives up', async () => {
    const d = await readyDraft([1000]);
    server.offline = true; // every call fails with a network error
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });
    expect(sleeps).toEqual([1000, 4000]); // two retries, then the normal error + manual resume
    expect(server.createCalls).toBe(0); // never reached the server, never created anything
    server.offline = false;
    expect((await submitDraft(latest(d.id), deps)).trackingCode).toBeTruthy(); // manual resume still works
  });

  it('429 and 503 from the API are transient; 400/404/422 are not', async () => {
    const d = await readyDraft([1000]);
    let calls = 0;
    const real = server.api.createReport;
    server.api.createReport = async (...a) => {
      calls += 1;
      if (calls === 1) throw new ApiError(429, 'slow down', 'RATE_LIMITED');
      if (calls === 2) throw new ApiError(503, 'later', 'SERVICE_UNAVAILABLE');
      return real(...a);
    };
    expect((await submitDraft(d, deps)).trackingCode).toBeTruthy();
    expect(calls).toBe(3);
    expect(sleeps).toEqual([1000, 4000]);

    sleeps.length = 0;
    const d2 = await readyDraft([1100]);
    let hard = 0;
    server.api.createReport = async () => {
      hard += 1;
      throw new ApiError(400, 'invalid', 'VALIDATION_FAILED');
    };
    await expect(submitDraft(d2, deps)).rejects.toMatchObject({ code: 'validation' });
    expect(hard).toBe(1); // a final answer is never repeated
    expect(sleeps).toEqual([]);
  });

  it('a 503 from storage is retried; an expired URL (403) is NOT retried but refreshed; verification failures are final', async () => {
    const d = await readyDraft([1000]);
    let storageCalls = 0;
    const realPut = server.putBytes;
    deps.putBytes = async (...a) => {
      storageCalls += 1;
      if (storageCalls === 1) return { status: 503, body: '' };
      return realPut(...a);
    };
    await submitDraft(d, deps);
    expect(storageCalls).toBe(2);
    expect(sleeps).toEqual([1000]);

    sleeps.length = 0;
    const d2 = await readyDraft([1200]);
    server.completeError = new ApiError(422, 'refused', 'EVIDENCE_TYPE_MISMATCH');
    await expect(submitDraft(d2, deps)).rejects.toMatchObject({ code: 'rejected' });
    expect(sleeps).toEqual([]); // no pointless retries of a definitive refusal
  });

  it('without configured delays nothing is retried automatically (the tests above this block rely on that)', async () => {
    deps = { ...deps, retryDelaysMs: undefined };
    const d = await readyDraft([1000]);
    server.dropPut = 1;
    await expect(submitDraft(d, deps)).rejects.toMatchObject({ code: 'network' });
    expect(sleeps).toEqual([]);
  });
});

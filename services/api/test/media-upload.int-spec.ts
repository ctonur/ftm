/**
 * Phase 5 – media & evidence upload service against the real API, PostgreSQL, the storage gateway
 * (nginx, presigned-only) and MinIO (test buckets, least-privilege API + presign users).
 *
 *   POST …/evidence/{eid}/uploads  →  device PUTs DIRECTLY to MinIO via the gateway  →  POST …/complete
 */
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Client } from 'minio';
import sharp from 'sharp';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ThumbnailService } from '../src/modules/evidence/thumbnail.service.js';
import {
  createTestApp,
  directUpload,
  fixture,
  heicLike,
  photo,
  putPresigned,
  realJpeg,
  realPng,
  sha256Hex,
  submitReport,
  uploadAllParts,
  validReport,
  video,
  withDb,
  type EvidenceFixture,
  type UploadAuthorization,
} from './helpers.js';
import { accessToken, newIdentity, type TestIdentity } from './token-factory.js';

let app: INestApplication<App>;
const citizen = newIdentity(['CITIZEN']);
const other = newIdentity(['CITIZEN']);
const reviewer = newIdentity(['CITIZEN', 'REVIEWER']);
const tokens = new Map<string, string>();
const auth = (id: TestIdentity) => `Bearer ${tokens.get(id.sub)}`;
const api = () => request(app.getHttpServer());

const MiB = 1024 * 1024;
const PART = Number(process.env.UPLOAD_PART_SIZE_BYTES); // 5 MiB in tests
const gateway = process.env.STORAGE_PUBLIC_ENDPOINT!;
const internal = new URL(process.env.STORAGE_ENDPOINT!);
const minio = new Client({
  endPoint: internal.hostname,
  port: Number(internal.port),
  useSSL: false,
  accessKey: process.env.STORAGE_ACCESS_KEY!,
  secretKey: process.env.STORAGE_SECRET_KEY!,
  region: 'us-east-1',
});
const BUCKET = process.env.STORAGE_BUCKET!;
const UPLOADS = `${BUCKET}-uploads`;
const DERIVED = `${BUCKET}-derived`;

async function readObject(bucket: string, key: string, versionId?: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of await minio.getObject(bucket, key, versionId ? { versionId } : undefined)) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
async function exists(bucket: string, key: string): Promise<boolean> {
  try {
    await minio.statObject(bucket, key);
    return true;
  } catch {
    return false;
  }
}

interface Draft {
  id: string;
  trackingCode: string;
  evidence: { id: string; sha256: string; uploadsPath: string; status: string }[];
}

async function createDraft(id: TestIdentity, evidence: EvidenceFixture[]): Promise<Draft> {
  const res = await api().post('/api/v1/reports').set({ authorization: auth(id), 'idempotency-key': randomUUID() }).send(validReport({}, evidence));
  expect(res.status).toBe(201);
  return res.body.data;
}

const authorize = (id: TestIdentity, d: Draft, i = 0) => api().post(`/api/v1/reports/${d.id}/evidence/${d.evidence[i]!.id}/uploads`).set({ authorization: auth(id) });
const complete = (id: TestIdentity, a: UploadAuthorization) => api().post(a.completePath).set({ authorization: auth(id) });
const evidenceRow = (eid: string) =>
  withDb(async (c) => (await c.query('SELECT * FROM evidence WHERE id = $1', [eid])).rows[0] as Record<string, unknown>);
const uploadRow = (uid: string) =>
  withDb(async (c) => (await c.query('SELECT * FROM evidence_uploads WHERE id = $1', [uid])).rows[0] as Record<string, unknown>);
const auditCount = (action: string, entityId: string) =>
  withDb(async (c) => Number((await c.query('SELECT count(*) FROM audit_logs WHERE action = $1 AND entity_id = $2', [action, entityId])).rows[0].count));

/** Writes part of a body to a presigned URL and then kills the connection (lost network). */
function interruptedPut(url: string, body: Buffer, sendBytes: number): Promise<void> {
  return new Promise((resolve) => {
    const req = http.request(url, { method: 'PUT', headers: { 'content-length': String(body.length) } });
    req.on('error', () => resolve());
    req.on('response', (r) => {
      r.resume();
      resolve();
    });
    req.write(body.subarray(0, sendBytes), () => setTimeout(() => (req.destroy(), setTimeout(resolve, 300)), 100));
  });
}

beforeAll(async () => {
  app = await createTestApp();
  for (const id of [citizen, other, reviewer]) {
    tokens.set(id.sub, await accessToken(id));
    await api().get('/api/v1/me').set({ authorization: auth(id) }).expect(200);
  }
});

afterAll(async () => {
  await app?.get(ThumbnailService).idle();
  await app?.close();
});

// ---------------------------------------------------------------------------
describe('photo upload (presigned single PUT, direct to MinIO)', () => {
  it('authorizes, uploads through the gateway, verifies, preserves the original and records metadata', async () => {
    const original = await realJpeg({ make: 'TG-Phase5-Cam' });
    const fx = fixture(original, 'image/jpeg', { originalFilename: '../DCIM/IMG_2041.JPG' });
    const d = await createDraft(citizen, [fx]);
    expect(d.evidence[0]).toMatchObject({ status: 'pending_upload', uploadsPath: `/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/uploads` });

    const res = await authorize(citizen, d).expect(201);
    const a = res.body.data as UploadAuthorization;
    expect(a).toMatchObject({ mode: 'single', status: 'authorized', partCount: null, parts: [], headers: { 'Content-Type': 'image/jpeg' } });
    // Signed for the device-facing gateway with the presign-only identity; no secret in the URL.
    const url = new URL(a.url!);
    expect(url.origin).toBe(new URL(gateway).origin);
    expect(url.pathname).toBe(`/${UPLOADS}/uploads/${d.evidence[0]!.id}/${a.uploadId}`);
    expect(url.searchParams.get('X-Amz-Credential')).toMatch(new RegExp(`^${process.env.STORAGE_PRESIGN_ACCESS_KEY}/`));
    expect(Number(url.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(900);
    expect(a.url).not.toContain(process.env.STORAGE_PRESIGN_SECRET_KEY!);
    expect(a.url).not.toContain(process.env.STORAGE_SECRET_KEY!);
    expect(JSON.stringify(res.body)).not.toContain(process.env.STORAGE_ACCESS_KEY!);

    const before = (await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) })).body.data.updatedAt;
    expect((await putPresigned(a.url!, original, a.headers)).status).toBe(200);
    const done = await complete(citizen, a).expect(200);
    expect(done.body.data).toMatchObject({
      status: 'uploaded',
      verified: true,
      sha256: fx.meta.sha256,
      originalFilename: 'IMG_2041.JPG',
      processingStatus: 'processing',
      uploadsPath: null,
    });

    // Stored original is byte-identical (EXIF + GPS kept), pinned to a version; staging is cleaned up.
    const row = await evidenceRow(d.evidence[0]!.id);
    expect(row).toMatchObject({ status: 'UPLOADED', server_sha256: fx.meta.sha256, original_filename: 'IMG_2041.JPG' });
    expect(row.storage_version_id).toBeTruthy();
    const stored = await readObject(BUCKET, row.storage_key as string, row.storage_version_id as string);
    expect(sha256Hex(stored)).toBe(fx.meta.sha256);
    const meta = await sharp(stored).metadata();
    expect(meta.exif?.includes(Buffer.from('TG-Phase5-Cam'))).toBe(true);
    expect(await exists(UPLOADS, `uploads/${d.evidence[0]!.id}/${a.uploadId}`)).toBe(false);
    expect(await uploadRow(a.uploadId)).toMatchObject({ status: 'VERIFIED', mode: 'SINGLE' });
    expect(await auditCount('evidence.upload_authorized', d.evidence[0]!.id)).toBe(1);
    expect(await auditCount('evidence.uploaded', d.evidence[0]!.id)).toBe(1);

    // Report updated.
    const after = (await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) })).body.data;
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThan(new Date(before).getTime());
  });

  it('creates a separate thumbnail (derived bucket, metadata stripped) without touching the original', async () => {
    const original = await realJpeg({ width: 2000, height: 1000, make: 'TG-Thumb-Cam' });
    const fx = fixture(original, 'image/jpeg');
    const d = await createDraft(citizen, [fx]);
    await directUpload(app.getHttpServer(), auth(citizen), d.id, d.evidence[0]!.id, original);
    await app.get(ThumbnailService).idle();

    const ev = (await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) })).body.data.evidence[0];
    expect(ev).toMatchObject({ processingStatus: 'ready', thumbnailAvailable: true });
    const t = (await api().get(`/api/v1/reports/${d.id}/evidence/${ev.id}/thumbnail-url`).set({ authorization: auth(citizen) }).expect(200)).body.data;
    expect(new URL(t.url).pathname).toBe(`/${DERIVED}/reports/${d.id}/evidence/${ev.id}/thumbnail.jpg`);
    const thumb = Buffer.from(await (await fetch(t.url)).arrayBuffer());
    const tm = await sharp(thumb).metadata();
    expect(tm).toMatchObject({ format: 'jpeg', width: 480, height: 240 });
    expect(tm.exif).toBeUndefined(); // no GPS/camera data in previews
    expect(sha256Hex(thumb)).toBe(t.sha256);

    const row = await evidenceRow(ev.id);
    expect(sha256Hex(await readObject(BUCKET, row.storage_key as string))).toBe(fx.meta.sha256); // original unchanged
    expect(await exists(BUCKET, `reports/${d.id}/evidence/${ev.id}/thumbnail.jpg`)).toBe(false); // never next to originals
  });

  it('accepts PNG and HEIC (HEIC gets no server thumbnail: no HEVC decoder on-prem)', async () => {
    const png = fixture(await realPng(), 'image/png');
    const heic = fixture(heicLike(), 'image/heic');
    const d = await createDraft(citizen, [png, heic]);
    for (const [i, fx] of [png, heic].entries()) await directUpload(app.getHttpServer(), auth(citizen), d.id, d.evidence[i]!.id, fx.bytes);
    await app.get(ThumbnailService).idle();
    const evs = (await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) })).body.data.evidence;
    expect(evs.map((e: { mimeType: string; processingStatus: string; thumbnailAvailable: boolean }) => [e.mimeType, e.processingStatus, e.thumbnailAvailable])).toEqual([
      ['image/png', 'ready', true],
      ['image/heic', 'ready', false],
    ]);
  });
});

// ---------------------------------------------------------------------------
describe('video upload', () => {
  it('MP4: server measures the duration from the container; no thumbnail for videos', async () => {
    const fx = video(15, 300 * 1024);
    const d = await createDraft(citizen, [fx]);
    const ev = await directUpload(app.getHttpServer(), auth(citizen), d.id, d.evidence[0]!.id, fx.bytes);
    expect(ev).toMatchObject({ kind: 'video', verified: true, durationSeconds: 15 });
    expect((await evidenceRow(d.evidence[0]!.id)).duration_ms).toBe(15_000);
    await app.get(ThumbnailService).idle();
    await api().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/thumbnail-url`).set({ authorization: auth(citizen) }).expect(404);
  });

  it('MOV (video/quicktime, iPhone "qt" brand) is accepted', async () => {
    const fx = video(8, 128 * 1024, { mimeType: 'video/quicktime', brand: 'qt' });
    const d = await createDraft(citizen, [fx]);
    await expect(directUpload(app.getHttpServer(), auth(citizen), d.id, d.evidence[0]!.id, fx.bytes)).resolves.toMatchObject({ durationSeconds: 8 });
  });

  it('rejects a video longer than the category limit even if the device declared less (duration limit)', async () => {
    const real = video(95, 64 * 1024); // container says 95 s
    const lying = { ...real, meta: { ...real.meta, durationSeconds: 30 } }; // device claims 30 s
    const d = await createDraft(citizen, [lying]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await uploadAllParts(a, real.bytes);
    const res = await complete(citizen, a).expect(422);
    expect(res.body.error.code).toBe('EVIDENCE_DURATION_EXCEEDED');
    expect(await uploadRow(a.uploadId)).toMatchObject({ status: 'FAILED', failure_code: 'evidence_duration_exceeded' });
    expect((await evidenceRow(d.evidence[0]!.id)).status).toBe('PENDING_UPLOAD');
    expect(await auditCount('evidence.rejected', d.evidence[0]!.id)).toBe(1);
  });

  it('rejects declared durations over the limit up front, and unreadable video containers on completion', async () => {
    const tooLong = video(61);
    const res = await api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': randomUUID() }).send(validReport({}, [tooLong])).expect(400);
    expect(JSON.stringify(res.body.error.details)).toContain('durationSeconds');

    const garbage = Buffer.concat([video(5, 4096).bytes.subarray(0, 40), randomBytes(8192)]); // ftyp ok, rest garbage
    const fx = fixture(garbage, 'video/mp4', { durationSeconds: 5 });
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await uploadAllParts(a, garbage);
    expect((await complete(citizen, a).expect(422)).body.error.code).toBe('EVIDENCE_UNREADABLE');
  });

  it('several media files (photos + videos) in one report, then submit', async () => {
    const items = [photo(), fixture(await realJpeg({ width: 320, height: 240 }), 'image/jpeg'), video(20, 200 * 1024), video(5, 50 * 1024, { mimeType: 'video/quicktime', brand: 'qt' })];
    const report = await submitReport(app.getHttpServer(), auth(citizen), {}, items);
    expect(report.status).toBe('submitted');
    const detail = (await api().get(`/api/v1/reports/${report.id}`).set({ authorization: auth(citizen) })).body.data;
    expect(detail.evidence).toHaveLength(4);
    expect(detail.evidence.every((e: { verified: boolean }) => e.verified)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('large file upload (multipart, presigned parts)', () => {
  it(`uploads a 33 MiB video in ${Math.ceil(33 / 5)} parts directly to MinIO and verifies the assembled file`, async () => {
    const fx = video(45, 33 * MiB);
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    expect(a).toMatchObject({ mode: 'multipart', url: null, partSize: PART, partCount: Math.ceil(fx.bytes.length / PART), uploadedParts: [] });
    expect(a.parts).toHaveLength(a.partCount!);
    expect(a.parts.at(-1)!.sizeBytes).toBe(fx.bytes.length - (a.partCount! - 1) * PART);
    for (const p of a.parts) expect(new URL(p.url).searchParams.get('partNumber')).toBe(String(p.partNumber));

    await uploadAllParts(a, fx.bytes);
    const done = await complete(citizen, a).expect(200);
    expect(done.body.data).toMatchObject({ verified: true, sizeBytes: fx.bytes.length, durationSeconds: 45 });
    const row = await evidenceRow(d.evidence[0]!.id);
    expect(sha256Hex(await readObject(BUCKET, row.storage_key as string))).toBe(fx.meta.sha256);
    expect(await uploadRow(a.uploadId)).toMatchObject({ status: 'VERIFIED', mode: 'MULTIPART', part_count: a.partCount });
  }, 120_000);
});

// ---------------------------------------------------------------------------
describe('interrupted upload and retry', () => {
  it('multipart: connection lost mid-part → resume uploads only the missing parts', async () => {
    const fx = video(30, 16 * MiB); // 4 parts
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    const slice = (n: number) => fx.bytes.subarray((n - 1) * PART, (n - 1) * PART + a.parts[n - 1]!.sizeBytes);

    for (const n of [1, 2]) expect((await putPresigned(a.parts[n - 1]!.url, slice(n))).status).toBe(200);
    await interruptedPut(a.parts[2]!.url, slice(3), 1 * MiB); // network drops during part 3

    const early = await complete(citizen, a).expect(422);
    expect(early.body.error.code).toBe('UPLOAD_INCOMPLETE');
    expect(early.body.error.details.map((x: { field: string }) => x.field)).toEqual(['parts.3', 'parts.4']);

    const resume = (await api().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/uploads/${a.uploadId}`).set({ authorization: auth(citizen) }).expect(200))
      .body.data as UploadAuthorization;
    expect(resume.status).toBe('authorized');
    expect(resume.uploadedParts.map((p) => p.partNumber)).toEqual([1, 2]);
    expect(resume.parts.map((p) => p.partNumber)).toEqual([3, 4]);
    await uploadAllParts(resume, fx.bytes);
    const done = await complete(citizen, a).expect(200);
    expect(done.body.data.verified).toBe(true);
  }, 60_000);

  it('single PUT: an interrupted upload stores nothing; retrying the same URL succeeds', async () => {
    const fx = fixture(await realJpeg({ width: 1200, height: 900 }), 'image/jpeg');
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await interruptedPut(a.url!, fx.bytes, Math.floor(fx.bytes.length / 3));
    expect((await complete(citizen, a).expect(422)).body.error.code).toBe('UPLOAD_INCOMPLETE');
    expect((await uploadRow(a.uploadId)).status).toBe('AUTHORIZED'); // still usable

    expect((await putPresigned(a.url!, fx.bytes)).status).toBe(200);
    await complete(citizen, a).expect(200);
  });

  it('a new authorization supersedes the old one (old upload is aborted and cannot complete)', async () => {
    const fx = video(10, 6 * MiB); // multipart (2 parts)
    const d = await createDraft(citizen, [fx]);
    const first = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await putPresigned(first.parts[0]!.url, fx.bytes.subarray(0, PART));
    const second = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    expect(second.uploadId).not.toBe(first.uploadId);
    expect(await uploadRow(first.uploadId)).toMatchObject({ status: 'ABORTED', failure_code: 'superseded' });
    expect((await complete(citizen, first).expect(410)).body.error.code).toBe('UPLOAD_EXPIRED');
    // The aborted multipart upload no longer accepts parts.
    expect((await putPresigned(first.parts[1]!.url, fx.bytes.subarray(PART))).status).toBe(404);
    await uploadAllParts(second, fx.bytes);
    await complete(citizen, second).expect(200);
  });

  it('expired upload references are refused (410) and discarded', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await putPresigned(a.url!, fx.bytes);
    await withDb((c) => c.query(`UPDATE evidence_uploads SET expires_at = now() - interval '1 minute' WHERE id = $1`, [a.uploadId]));
    expect((await complete(citizen, a).expect(410)).body.error.code).toBe('UPLOAD_EXPIRED');
    expect(await exists(UPLOADS, `uploads/${d.evidence[0]!.id}/${a.uploadId}`)).toBe(false);
    const view = (await api().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/uploads/${a.uploadId}`).set({ authorization: auth(citizen) })).body.data;
    expect(view).toMatchObject({ status: 'aborted', url: null, parts: [] });
  });

  it('the client can abort an upload explicitly', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await putPresigned(a.url!, fx.bytes);
    await api().delete(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/uploads/${a.uploadId}`).set({ authorization: auth(citizen) }).expect(204);
    expect(await exists(UPLOADS, `uploads/${d.evidence[0]!.id}/${a.uploadId}`)).toBe(false);
    expect(await auditCount('evidence.upload_aborted', d.evidence[0]!.id)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
describe('invalid MIME type', () => {
  it.each([['text/plain'], ['image/gif'], ['application/octet-stream'], ['video/x-msvideo']])('rejects declared %s (400)', async (mimeType) => {
    const fx = { ...photo(), meta: { ...photo().meta, mimeType } };
    const res = await api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': randomUUID() }).send(validReport({}, [fx])).expect(400);
    expect(JSON.stringify(res.body.error.details)).toContain('mimeType');
  });

  it.each([
    ['PNG bytes declared as JPEG', async () => realPng(64, 64), 'image/jpeg'],
    ['HTML declared as JPEG', async () => Buffer.from('<!DOCTYPE html><script>alert(1)</script>'.repeat(50)), 'image/jpeg'],
    ['Windows executable declared as MP4', async () => Buffer.concat([Buffer.from('MZ\x90\x00', 'latin1'), randomBytes(4096)]), 'video/mp4'],
    ['JPEG declared as video', async () => (await realJpeg({ width: 64, height: 64 })), 'video/mp4'],
  ])('content sniffing: %s → 422 EVIDENCE_TYPE_MISMATCH, nothing stored', async (_name, make, mimeType) => {
    const bytes = await make();
    const fx = fixture(bytes, mimeType, mimeType.startsWith('video') ? { durationSeconds: 5 } : {});
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await uploadAllParts(a, bytes);
    expect((await complete(citizen, a).expect(422)).body.error.code).toBe('EVIDENCE_TYPE_MISMATCH');
    const row = await evidenceRow(d.evidence[0]!.id);
    expect(row.status).toBe('PENDING_UPLOAD');
    expect(await exists(BUCKET, row.storage_key as string)).toBe(false);
    expect(await exists(UPLOADS, `uploads/${d.evidence[0]!.id}/${a.uploadId}`)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe('file-size rejection', () => {
  it('declared size above the 500 MB limit → 400', async () => {
    const fx = { ...photo(), meta: { ...photo().meta, sizeBytes: 500 * MiB + 1 } };
    const res = await api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': randomUUID() }).send(validReport({}, [fx])).expect(400);
    expect(JSON.stringify(res.body.error.details)).toContain('sizeBytes');
  });

  it('the gateway refuses request bodies above its cap (413) before they reach storage', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    const r = await putPresigned(a.url!, Buffer.alloc(18 * MiB, 1));
    expect(r.status).toBe(413);
    expect((await complete(citizen, a).expect(422)).body.error.code).toBe('UPLOAD_INCOMPLETE');
  });

  it('bytes larger than declared (within the cap) fail verification', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await putPresigned(a.url!, Buffer.concat([fx.bytes, Buffer.from('extra')]));
    expect((await complete(citizen, a).expect(422)).body.error.code).toBe('EVIDENCE_INTEGRITY_FAILED');
  });

  it('multipart parts with the wrong size are rejected and the upload is discarded', async () => {
    const fx = video(10, 7 * MiB);
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await putPresigned(a.parts[0]!.url, fx.bytes.subarray(0, PART));
    await putPresigned(a.parts[1]!.url, Buffer.concat([fx.bytes.subarray(PART), Buffer.alloc(1024)])); // last part too big
    expect((await complete(citizen, a).expect(422)).body.error.code).toBe('EVIDENCE_INTEGRITY_FAILED');
    expect((await uploadRow(a.uploadId)).status).toBe('FAILED');
  });
});

// ---------------------------------------------------------------------------
describe('hash verification', () => {
  it('different bytes of the same size → 422, audited, evidence stays pending; correct retry succeeds', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    const tampered = Buffer.from(fx.bytes);
    tampered[tampered.length - 10] = tampered[tampered.length - 10]! ^ 0xff;
    await putPresigned(a.url!, tampered);
    const res = await complete(citizen, a).expect(422);
    expect(res.body.error.code).toBe('EVIDENCE_INTEGRITY_FAILED');
    expect(await auditCount('evidence.integrity_failed', d.evidence[0]!.id)).toBe(1);
    const row = await evidenceRow(d.evidence[0]!.id);
    expect(row).toMatchObject({ status: 'PENDING_UPLOAD', server_sha256: null });
    expect(await exists(BUCKET, row.storage_key as string)).toBe(false);

    await directUpload(app.getHttpServer(), auth(citizen), d.id, d.evidence[0]!.id, fx.bytes);
    expect((await evidenceRow(d.evidence[0]!.id)).server_sha256).toBe(fx.meta.sha256);
  });

  it('the database refuses UPLOADED evidence whose server hash differs from the device hash', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await expect(
      withDb((c) => c.query(`UPDATE evidence SET status = 'UPLOADED', server_sha256 = $2 WHERE id = $1`, [d.evidence[0]!.id, 'a'.repeat(64)])),
    ).rejects.toThrow(/evidence_uploaded_hash_chk/);
  });
});

// ---------------------------------------------------------------------------
describe('duplicate upload', () => {
  it('completing twice returns the same verified evidence (one audit entry)', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await putPresigned(a.url!, fx.bytes);
    const r1 = await complete(citizen, a).expect(200);
    const r2 = await complete(citizen, a).expect(200);
    const { processingStatus: _p1, ...first } = r1.body.data; // thumbnail job may finish in between
    const { processingStatus: _p2, ...second } = r2.body.data;
    expect(second).toEqual(first);
    expect(await auditCount('evidence.uploaded', d.evidence[0]!.id)).toBe(1);
  });

  it('concurrent completions: exactly one verification, evidence recorded once', async () => {
    const fx = video(12, 3 * MiB);
    const d = await createDraft(citizen, [fx]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await uploadAllParts(a, fx.bytes);
    const results = await Promise.all(Array.from({ length: 5 }, () => complete(citizen, a)));
    expect(results.every((r) => r.status === 200 || (r.status === 409 && r.body.error.code === 'UPLOAD_IN_PROGRESS'))).toBe(true);
    expect(results.some((r) => r.status === 200)).toBe(true);
    expect(await auditCount('evidence.uploaded', d.evidence[0]!.id)).toBe(1);
  });

  it('uploading already verified evidence again is refused (409) and the original is kept', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await directUpload(app.getHttpServer(), auth(citizen), d.id, d.evidence[0]!.id, fx.bytes);
    expect((await authorize(citizen, d).expect(409)).body.error.code).toBe('EVIDENCE_ALREADY_UPLOADED');
  });

  it('the same file cannot be attached twice to one report', async () => {
    const fx = photo();
    const dup = await api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': randomUUID() }).send(validReport({}, [fx, fx])).expect(400);
    expect(JSON.stringify(dup.body.error.details)).toContain('more than once');
    const d = await createDraft(citizen, [fx]);
    const again = await api().post(`/api/v1/reports/${d.id}/evidence`).set({ authorization: auth(citizen) }).send(fx.meta).expect(409);
    expect(again.body.error.code).toBe('DUPLICATE_EVIDENCE');
  });
});

// ---------------------------------------------------------------------------
describe('evidence management (drafts)', () => {
  it('adds and removes evidence while drafting; limits and draft-only rules apply', async () => {
    const d = await createDraft(citizen, [photo()]);
    const added = await api().post(`/api/v1/reports/${d.id}/evidence`).set({ authorization: auth(citizen) }).send(video(9).meta).expect(201);
    expect(added.body.data).toMatchObject({ kind: 'video', status: 'pending_upload' });

    const extra = Array.from({ length: 3 }, () => photo().meta);
    for (const m of extra) await api().post(`/api/v1/reports/${d.id}/evidence`).set({ authorization: auth(citizen) }).send(m).expect(201);
    const sixth = await api().post(`/api/v1/reports/${d.id}/evidence`).set({ authorization: auth(citizen) }).send(photo().meta).expect(400);
    expect(JSON.stringify(sixth.body.error.details)).toContain('at most 5');

    await api().delete(`/api/v1/reports/${d.id}/evidence/${added.body.data.id}`).set({ authorization: auth(citizen) }).expect(204);
    const after = (await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) })).body.data;
    expect(after.evidence).toHaveLength(4);
    expect(await auditCount('evidence.removed', added.body.data.id)).toBe(1);
  });

  it('removing uploaded evidence discards its stored object (delete marker) and staging bytes', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx, photo()]);
    await directUpload(app.getHttpServer(), auth(citizen), d.id, d.evidence[0]!.id, fx.bytes);
    const key = (await evidenceRow(d.evidence[0]!.id)).storage_key as string;
    await api().delete(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}`).set({ authorization: auth(citizen) }).expect(204);
    expect(await exists(BUCKET, key)).toBe(false);
  });

  it('submitted reports are immutable: no adding, removing or uploading', async () => {
    const r = await submitReport(app.getHttpServer(), auth(citizen));
    const detail = (await api().get(`/api/v1/reports/${r.id}`).set({ authorization: auth(citizen) })).body.data;
    await api().post(`/api/v1/reports/${r.id}/evidence`).set({ authorization: auth(citizen) }).send(photo().meta).expect(422);
    await api().delete(`/api/v1/reports/${r.id}/evidence/${detail.evidence[0].id}`).set({ authorization: auth(citizen) }).expect(422);
    await api().post(`/api/v1/reports/${r.id}/evidence/${detail.evidence[0].id}/uploads`).set({ authorization: auth(citizen) }).expect(422);
  });
});

// ---------------------------------------------------------------------------
describe('secure download & unauthorized file access', () => {
  let report: { id: string };
  let evidenceId: string;
  let fx: EvidenceFixture;

  beforeAll(async () => {
    fx = fixture(await realJpeg({ width: 400, height: 300 }), 'image/jpeg');
    report = await submitReport(app.getHttpServer(), auth(citizen), {}, [fx]);
    evidenceId = (await api().get(`/api/v1/reports/${report.id}`).set({ authorization: auth(citizen) })).body.data.evidence[0].id;
  });

  it('reporter and reviewer get a short-lived, version-pinned, audited download URL for the original', async () => {
    for (const who of [citizen, reviewer]) {
      const res = await api().get(`/api/v1/reports/${report.id}/evidence/${evidenceId}/download-url`).set({ authorization: auth(who) }).expect(200);
      const dl = res.body.data;
      const url = new URL(dl.url);
      expect(url.origin).toBe(new URL(gateway).origin);
      expect(url.searchParams.get('versionId')).toBeTruthy();
      expect(Number(url.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(300);
      const r = await fetch(dl.url);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-disposition')).toMatch(/^attachment; filename="TG-\d{4}-\d{6}-1\.jpg"$/);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      expect(sha256Hex(Buffer.from(await r.arrayBuffer()))).toBe(fx.meta.sha256);
    }
    const audits = await withDb(async (c) =>
      (await c.query(`SELECT actor_id, metadata FROM audit_logs WHERE action = 'evidence.download_authorized' AND entity_id = $1 ORDER BY created_at`, [evidenceId])).rows,
    );
    expect(audits.map((a) => a.metadata.asReviewer)).toEqual([false, true]);
  });

  it('other citizens, anonymous callers and reviewers on drafts get nothing', async () => {
    await api().get(`/api/v1/reports/${report.id}/evidence/${evidenceId}/download-url`).set({ authorization: auth(other) }).expect(404);
    await api().get(`/api/v1/reports/${report.id}/evidence/${evidenceId}/download-url`).expect(401);
    await api().get(`/api/v1/reports/${report.id}/evidence/${evidenceId}/thumbnail-url`).set({ authorization: auth(other) }).expect(404);

    const d = await createDraft(citizen, [photo()]);
    await authorize(other, d).expect(404);
    await api().post(`/api/v1/reports/${d.id}/evidence`).set({ authorization: auth(other) }).send(photo().meta).expect(404);
    await api().delete(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}`).set({ authorization: auth(other) }).expect(404);
    await authorize(reviewer, d).expect(404); // reviewers cannot touch or see drafts
    await api().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/download-url`).set({ authorization: auth(reviewer) }).expect(404);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    await api().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/uploads/${a.uploadId}`).set({ authorization: auth(other) }).expect(404);
    await api().post(a.completePath).set({ authorization: auth(other) }).expect(404);
    // Reviewer-only accounts cannot upload at all (CITIZEN role required).
    const reviewerOnly = newIdentity(['REVIEWER']);
    await api().post(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}/uploads`).set({ authorization: `Bearer ${await accessToken(reviewerOnly)}` }).expect(403);
  });

  it('the storage gateway refuses anything that is not a valid presigned request', async () => {
    const key = (await evidenceRow(evidenceId)).storage_key as string;
    const dl = (await api().get(`/api/v1/reports/${report.id}/evidence/${evidenceId}/download-url`).set({ authorization: auth(citizen) })).body.data;
    const status = async (url: string, init?: RequestInit) => (await fetch(url, init)).status;

    expect(await status(`${gateway}/${BUCKET}/${key}`)).toBe(403); // unsigned
    expect(await status(dl.url.replace(/X-Amz-Signature=[0-9a-f]+/, `X-Amz-Signature=${'0'.repeat(64)}`))).toBe(403); // forged signature
    const otherKey = dl.url.replace(evidenceId, randomUUID());
    expect(await status(otherKey)).toBe(403); // signature bound to one object
    expect(await status(dl.url, { method: 'PUT', body: 'x' })).toBe(403); // download URL cannot write
    expect(await status(dl.url, { method: 'DELETE' })).toBe(403);
    expect(await status(`${gateway}/${BUCKET}?list-type=2&X-Amz-Signature=${'a'.repeat(64)}`)).toBe(403); // no listing
    expect(await status(`${gateway}/${UPLOADS}/uploads/${randomUUID()}/${randomUUID()}?uploads&X-Amz-Signature=${'a'.repeat(64)}`, { method: 'POST' })).toBe(403);
    expect(await status(`${gateway}/minio/admin/v3/info`)).toBe(403);

    // Header-signed requests (static credentials) never pass – even with VALID API credentials.
    const viaGateway = new URL(gateway);
    const leaked = new Client({
      endPoint: viaGateway.hostname,
      port: Number(viaGateway.port),
      useSSL: false,
      accessKey: process.env.STORAGE_ACCESS_KEY!,
      secretKey: process.env.STORAGE_SECRET_KEY!,
      region: 'us-east-1',
    });
    await expect(leaked.statObject(BUCKET, key)).rejects.toThrow();
    await expect(leaked.listBuckets()).rejects.toThrow();

    // An upload URL cannot be used to read.
    const d = await createDraft(citizen, [photo()]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    expect(await status(a.url!)).toBe(403);
  });

  it('presign identity cannot write originals or read staging, even with a correctly signed URL', async () => {
    const presigner = new Client({
      endPoint: new URL(gateway).hostname,
      port: Number(new URL(gateway).port),
      useSSL: false,
      accessKey: process.env.STORAGE_PRESIGN_ACCESS_KEY!,
      secretKey: process.env.STORAGE_PRESIGN_SECRET_KEY!,
      region: 'us-east-1',
    });
    const key = (await evidenceRow(evidenceId)).storage_key as string;
    const overwrite = await presigner.presignedUrl('PUT', BUCKET, key, 60);
    expect((await putPresigned(overwrite, Buffer.from('fake'))).status).toBe(403); // gateway: PUT only into staging
    const d = await createDraft(citizen, [photo()]);
    const a = (await authorize(citizen, d).expect(201)).body.data as UploadAuthorization;
    expect((await putPresigned(a.url!, randomBytes(1024))).status).toBe(200);
    const readStaging = await presigner.presignedUrl('GET', UPLOADS, `uploads/${d.evidence[0]!.id}/${a.uploadId}`, 60);
    expect((await fetch(readStaging)).status).toBe(403);
    // The original is untouched.
    expect(sha256Hex(await readObject(BUCKET, key))).toBe(fx.meta.sha256);
  });
});

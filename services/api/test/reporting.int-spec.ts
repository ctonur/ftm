/**
 * Phase 4 – citizen reporting workflow against the real API, PostgreSQL/PostGIS and MinIO
 * (dedicated, versioned test bucket; least-privilege API user).
 *
 *   POST /reports (DRAFT, Idempotency-Key) → PUT …/evidence/{id}/content (verified) → POST …/submit
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Client } from 'minio';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, jpegWithExif, photo, sha256Hex, submitReport, validReport, video, withDb, type EvidenceFixture } from './helpers.js';
import { accessToken, newIdentity, type TestIdentity } from './token-factory.js';

let app: INestApplication<App>;
let baseUrl: string;
const citizen = newIdentity(['CITIZEN']);
const other = newIdentity(['CITIZEN']);
const reviewer = newIdentity(['CITIZEN', 'REVIEWER']);
const tokens = new Map<string, string>();
const auth = (id: TestIdentity) => `Bearer ${tokens.get(id.sub)}`;
const api = () => request(app.getHttpServer());

const storageUrl = new URL(process.env.STORAGE_ENDPOINT!);
const minio = new Client({
  endPoint: storageUrl.hostname,
  port: Number(storageUrl.port),
  useSSL: false,
  accessKey: process.env.STORAGE_ACCESS_KEY!,
  secretKey: process.env.STORAGE_SECRET_KEY!,
});
const bucket = process.env.STORAGE_BUCKET!;

async function objectBytes(key: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of await minio.getObject(bucket, key)) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}
const storageKey = async (evidenceId: string) =>
  withDb(async (c) => (await c.query<{ k: string }>('SELECT storage_key AS k FROM evidence WHERE id = $1', [evidenceId])).rows[0]!.k);

interface Draft {
  id: string;
  trackingCode: string;
  version: number;
  evidence: { id: string; sha256: string; uploadPath: string; status: string }[];
}

async function createDraft(id: TestIdentity, evidence: EvidenceFixture[] = [photo()], key = randomUUID()): Promise<Draft> {
  const res = await api().post('/api/v1/reports').set({ authorization: auth(id), 'idempotency-key': key }).send(validReport({}, evidence));
  expect(res.status).toBe(201);
  return res.body.data;
}

const upload = (id: TestIdentity, path: string, fx: EvidenceFixture, body: Buffer = fx.bytes) =>
  api().put(path).set({ authorization: auth(id), 'content-type': fx.meta.mimeType }).send(body);

beforeAll(async () => {
  app = await createTestApp();
  await app.listen(0, '127.0.0.1');
  const addr = (app.getHttpServer() as unknown as import('node:http').Server).address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  for (const id of [citizen, other, reviewer]) {
    tokens.set(id.sub, await accessToken(id));
    await api().get('/api/v1/me').set({ authorization: auth(id) }).expect(200);
  }
});

afterAll(async () => {
  await app?.close();
});

// ---------------------------------------------------------------------------
describe('category catalogue', () => {
  it('GET /api/v1/categories is public and lists only "Yanlış Park" with its evidence rules', async () => {
    const res = await api().get('/api/v1/categories').expect(200);
    expect(res.body.data).toEqual([
      {
        code: 'illegal_parking',
        label: 'Yanlış Park',
        description: expect.any(String),
        icon: 'car',
        minEvidence: 1,
        maxEvidence: 5,
        allowedMediaKinds: ['photo', 'video'],
        maxVideoSeconds: 60,
      },
    ]);
  });

  it('the catalogue codes equal the shared-types list (extensible: other categories exist but are disabled)', async () => {
    const codes = await withDb(async (c) => (await c.query<{ code: string }>('SELECT code FROM violation_categories ORDER BY code')).rows.map((r) => r.code));
    expect(codes).toEqual(
      ['dangerous_overtaking', 'disabled_parking', 'emergency_lane', 'illegal_parking', 'mobile_phone', 'other', 'pedestrian_right_of_way', 'red_light', 'seat_belt', 'wrong_way'],
    );
  });
});

// ---------------------------------------------------------------------------
describe('duplicate prevention (Idempotency-Key)', () => {
  it('requires an Idempotency-Key header', async () => {
    const res = await api().post('/api/v1/reports').set({ authorization: auth(citizen) }).send(validReport()).expect(400);
    expect(res.body.error.details[0]).toMatchObject({ field: 'Idempotency-Key' });
  });

  it('replaying the same request returns the same report (200) instead of a duplicate', async () => {
    const fx = photo();
    const key = randomUUID();
    const first = await api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': key }).send(validReport({}, [fx])).expect(201);
    const again = await api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': key }).send(validReport({}, [fx])).expect(200);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(again.body.data.trackingCode).toBe(first.body.data.trackingCode);
  });

  it('concurrent double-submission with the same key creates exactly one report', async () => {
    const fx = photo();
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': key }).send(validReport({}, [fx]))),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    const count = await withDb(async (c) => Number((await c.query('SELECT count(*) AS n FROM reports WHERE client_request_id = $1', [key])).rows[0].n));
    expect(count).toBe(1);
  });

  it('reusing a key for a different report is a 409, never a silent mix-up', async () => {
    const key = randomUUID();
    await createDraft(citizen, [photo()], key);
    const res = await api().post('/api/v1/reports').set({ authorization: auth(citizen), 'idempotency-key': key }).send(validReport({}, [photo()])).expect(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('keys are scoped per user (another citizen may use the same key)', async () => {
    const key = randomUUID();
    const fx = photo();
    const a = await createDraft(citizen, [fx], key);
    const b = await createDraft(other, [fx], key);
    expect(a.id).not.toBe(b.id);
  });
});

// ---------------------------------------------------------------------------
describe('evidence upload', () => {
  it('stores the ORIGINAL bytes unchanged – EXIF metadata preserved, hash verified', async () => {
    const original = jpegWithExif('TG-ExifPreservationCam');
    const fx = photo(original);
    const d = await createDraft(citizen, [fx]);
    const res = await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200);
    expect(res.body.data).toMatchObject({ status: 'uploaded', verified: true, sha256: fx.meta.sha256, uploadPath: null, uploadedAt: expect.any(String) });

    const stored = await objectBytes(await storageKey(d.evidence[0]!.id));
    expect(stored.equals(original)).toBe(true); // byte-identical
    expect(sha256Hex(stored)).toBe(fx.meta.sha256);
    expect(stored.includes(Buffer.from('Exif\0\0', 'binary'))).toBe(true);
    expect(stored.includes(Buffer.from('TG-ExifPreservationCam'))).toBe(true);

    const row = await withDb(async (c) => (await c.query('SELECT server_sha256, status FROM evidence WHERE id = $1', [d.evidence[0]!.id])).rows[0]);
    expect(row).toEqual({ server_sha256: fx.meta.sha256, status: 'UPLOADED' });
  });

  it('photo and video in one report (multiple evidence)', async () => {
    const items = [photo(), photo(), video(15)];
    const d = await createDraft(citizen, items);
    for (const ev of d.evidence) {
      const fx = items.find((i) => i.meta.sha256 === ev.sha256)!;
      await upload(citizen, ev.uploadPath, fx).expect(200);
    }
    const r = await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) }).expect(200);
    expect(r.body.data.evidence.map((e: { kind: string; verified: boolean }) => [e.kind, e.verified]).sort()).toEqual([
      ['photo', true],
      ['photo', true],
      ['video', true],
    ]);
  });

  it('re-uploading verified evidence is an idempotent no-op', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200);
    const again = await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200);
    expect(again.body.data.verified).toBe(true);
    const uploads = await withDb(async (c) => Number((await c.query(`SELECT count(*) AS n FROM audit_logs WHERE action = 'evidence.uploaded' AND entity_id = $1`, [d.evidence[0]!.id])).rows[0].n));
    expect(uploads).toBe(1);
  });

  it('rejects modified bytes (same size, different content): integrity failure, nothing kept as evidence', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const tampered = Buffer.from(fx.bytes);
    tampered[tampered.length - 10] = tampered[tampered.length - 10]! ^ 0xff;
    const res = await upload(citizen, d.evidence[0]!.uploadPath, fx, tampered).expect(422);
    expect(res.body.error.code).toBe('EVIDENCE_INTEGRITY_FAILED');

    const row = await withDb(async (c) => (await c.query('SELECT status, server_sha256 FROM evidence WHERE id = $1', [d.evidence[0]!.id])).rows[0]);
    expect(row).toEqual({ status: 'PENDING_UPLOAD', server_sha256: null });
    await expect(objectBytes(await storageKey(d.evidence[0]!.id))).rejects.toThrow(); // not current
    const audit = await withDb(async (c) => (await c.query(`SELECT action FROM audit_logs WHERE entity_id = $1`, [d.evidence[0]!.id])).rows.map((r) => r.action));
    expect(audit).toContain('evidence.integrity_failed');

    await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200); // the genuine file still works
  });

  it.each([
    ['wrong Content-Type', { 'content-type': 'image/png' }, 415, 'UNSUPPORTED_MEDIA_TYPE'],
  ])('rejects %s', async (_n, headers, status, code) => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const res = await api().put(d.evidence[0]!.uploadPath).set({ authorization: auth(citizen), ...headers }).send(fx.bytes).expect(status);
    expect(res.body.error.code).toBe(code);
  });

  it('rejects a body larger than declared', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const res = await upload(citizen, d.evidence[0]!.uploadPath, fx, Buffer.concat([fx.bytes, Buffer.from('extra')])).expect(400);
    expect(res.body.error.details[0]).toMatchObject({ field: 'content-length' });
  });

  it('requires Content-Length (no unbounded chunked uploads)', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(`${baseUrl}${d.evidence[0]!.uploadPath}`, {
        method: 'PUT',
        headers: { authorization: auth(citizen), 'content-type': 'image/jpeg', 'transfer-encoding': 'chunked' },
      });
      req.on('response', (r) => {
        r.resume();
        resolve(r.statusCode!);
      });
      req.on('error', reject);
      req.end(fx.bytes);
    });
    expect(status).toBe(411);
  });

  it('network interruption mid-upload leaves the evidence pending; a retry completes it', async () => {
    const fx = video(10, 2 * 1024 * 1024);
    const d = await createDraft(citizen, [fx]);
    const path = d.evidence[0]!.uploadPath;

    await new Promise<void>((resolve) => {
      const req = http.request(`${baseUrl}${path}`, {
        method: 'PUT',
        headers: { authorization: auth(citizen), 'content-type': fx.meta.mimeType, 'content-length': String(fx.meta.sizeBytes) },
      });
      req.on('error', () => resolve()); // expected: we kill the socket
      req.write(fx.bytes.subarray(0, 512 * 1024), () => {
        setTimeout(() => {
          req.destroy(); // connection lost
          setTimeout(resolve, 300);
        }, 100);
      });
    });

    const mid = await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) }).expect(200);
    expect(mid.body.data.evidence[0]).toMatchObject({ status: 'pending_upload', verified: false });
    await api().post(`/api/v1/reports/${d.id}/submit`).set({ authorization: auth(citizen) }).expect(422);

    await upload(citizen, path, fx).expect(200);
    const done = await api().post(`/api/v1/reports/${d.id}/submit`).set({ authorization: auth(citizen) }).expect(200);
    expect(done.body.data.status).toBe('submitted');
  });

  it("other users cannot upload to someone else's draft (404)", async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await upload(other, d.evidence[0]!.uploadPath, fx).expect(404);
  });
});

// ---------------------------------------------------------------------------
describe('submission', () => {
  it('cannot submit before all evidence is uploaded (EVIDENCE_INCOMPLETE)', async () => {
    const items = [photo(), photo()];
    const d = await createDraft(citizen, items);
    await upload(citizen, d.evidence[0]!.uploadPath, items.find((i) => i.meta.sha256 === d.evidence[0]!.sha256)!).expect(200);
    const res = await api().post(`/api/v1/reports/${d.id}/submit`).set({ authorization: auth(citizen) }).expect(422);
    expect(res.body.error).toMatchObject({ code: 'EVIDENCE_INCOMPLETE', details: [{ field: 'evidence', message: '1 evidence item(s) not uploaded yet' }] });
  });

  it('submits: DRAFT → SUBMITTED with tracking code and submission time; evidence frozen', async () => {
    const r = await submitReport(app.getHttpServer(), auth(citizen));
    expect(r).toMatchObject({ status: 'submitted', trackingCode: expect.stringMatching(/^TG-\d{4}-\d{6}$/), submittedAt: expect.any(String) });
    const ev = (await api().get(`/api/v1/reports/${r.id}`).set({ authorization: auth(citizen) })).body.data.evidence[0];
    // Uploading after submission is refused (package frozen).
    await api().put(`/api/v1/reports/${r.id}/evidence/${ev.id}/content`).set({ authorization: auth(citizen), 'content-type': 'image/jpeg' }).send(Buffer.from('x')).expect(422);
  });

  it('duplicate submit (double tap / retry) returns the same submitted report, one transition', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200);
    const results = await Promise.all(Array.from({ length: 4 }, () => api().post(`/api/v1/reports/${d.id}/submit`).set({ authorization: auth(citizen) })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.data.trackingCode)).size).toBe(1);
    const later = await api().post(`/api/v1/reports/${d.id}/submit`).set({ authorization: auth(citizen) }).expect(200);
    expect(later.body.data.statusHistory.filter((h: { toStatus: string }) => h.toStatus === 'submitted')).toHaveLength(1);
  });

  it('only the reporter can submit', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200);
    await api().post(`/api/v1/reports/${d.id}/submit`).set({ authorization: auth(other) }).expect(404);
  });

  it('reviewers never see drafts; they see the report once submitted', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(reviewer) }).expect(404);
    await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200);
    await api().post(`/api/v1/reports/${d.id}/submit`).set({ authorization: auth(citizen) }).expect(200);
    await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(reviewer) }).expect(200);
  });
});

// ---------------------------------------------------------------------------
describe('cancellation', () => {
  it('a draft can be cancelled: soft-deleted, stored bytes removed from current view, audited', async () => {
    const fx = photo();
    const d = await createDraft(citizen, [fx]);
    await upload(citizen, d.evidence[0]!.uploadPath, fx).expect(200);
    const key = await storageKey(d.evidence[0]!.id);
    await api().delete(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) }).expect(204);
    await api().get(`/api/v1/reports/${d.id}`).set({ authorization: auth(citizen) }).expect(404);
    await expect(objectBytes(key)).rejects.toThrow();
    const audit = await withDb(async (c) => (await c.query(`SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at`, [d.id])).rows.map((r) => r.action));
    expect(audit).toEqual(['report.created', 'report.draft_deleted']);
  });

  it('submitted reports cannot be deleted (stay on record)', async () => {
    const r = await submitReport(app.getHttpServer(), auth(citizen));
    const res = await api().delete(`/api/v1/reports/${r.id}`).set({ authorization: auth(citizen) }).expect(422);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it("cannot cancel someone else's draft", async () => {
    const d = await createDraft(citizen);
    await api().delete(`/api/v1/reports/${d.id}`).set({ authorization: auth(other) }).expect(404);
  });
});

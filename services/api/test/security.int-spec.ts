/**
 * Security tests (OWASP API Security Top 10 / ASVS oriented) against the real application, database and storage.
 * Complements the focused suites: auth.int-spec (token validation), auth-keycloak.int-spec (real Keycloak),
 * database-hardening (privileges), media-upload (storage), rate-limit.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, photo, submitReport, validReport, withDb } from './helpers.js';
import { accessToken, newIdentity, type TestIdentity } from './token-factory.js';

let app: INestApplication<App>;
const victim = newIdentity(['CITIZEN']);
const attacker = newIdentity(['CITIZEN']);
const reviewer = newIdentity(['CITIZEN', 'REVIEWER']);
const admin = newIdentity(['CITIZEN', 'ADMIN']);
const reviewerOnly = newIdentity(['REVIEWER']);
const tokens = new Map<string, string>();
const bearer = (id: TestIdentity) => ({ authorization: `Bearer ${tokens.get(id.sub)}` });
const http = () => request(app.getHttpServer());

let submitted: { id: string; evidenceId: string };
let draft: { id: string; evidenceId: string };
let attackerReport: { id: string };
let uploadId: string;
let completePath: string;

beforeAll(async () => {
  app = await createTestApp();
  for (const id of [victim, attacker, reviewer, admin, reviewerOnly]) {
    tokens.set(id.sub, await accessToken(id));
    await http().get('/api/v1/me').set(bearer(id)).expect(200);
  }
  const s = await submitReport(app.getHttpServer(), bearer(victim).authorization);
  const sd = (await http().get(`/api/v1/reports/${s.id}`).set(bearer(victim))).body.data;
  submitted = { id: s.id, evidenceId: sd.evidence[0].id };
  const d = await http().post('/api/v1/reports').set({ ...bearer(victim), 'idempotency-key': randomUUID() }).send(validReport({}, [photo()])).expect(201);
  draft = { id: d.body.data.id, evidenceId: d.body.data.evidence[0].id };
  const authz = await http().post(`/api/v1/reports/${draft.id}/evidence/${draft.evidenceId}/uploads`).set(bearer(victim)).expect(201);
  uploadId = authz.body.data.uploadId;
  completePath = authz.body.data.completePath;
  const a = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': randomUUID() }).send(validReport({}, [photo()])).expect(201);
  attackerReport = { id: a.body.data.id };
});
afterAll(async () => {
  await app?.close();
});

describe('A01/A02 – every operation is authenticated (derived from the OpenAPI document, not hand-listed)', () => {
  it('the only public operations are health, liveness and the category catalogue', async () => {
    const doc = (await http().get('/api/docs/openapi.json').expect(200)).body;
    const open: string[] = [];
    const protectedOps: { method: string; path: string }[] = [];
    for (const [path, item] of Object.entries<Record<string, { security?: unknown[] }>>(doc.paths)) {
      for (const [method, op] of Object.entries(item)) {
        if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
        if (op.security?.length) protectedOps.push({ method, path });
        else open.push(`${method.toUpperCase()} ${path}`);
      }
    }
    expect(open.sort()).toEqual(['GET /api/v1/categories', 'GET /api/v1/health', 'GET /api/v1/health/live']);
    expect(protectedOps.length).toBeGreaterThanOrEqual(15); // 18 today; the point is that EVERY listed operation is checked below

    const fill = (p: string) => p.replace(/\{[^}]+\}/g, randomUUID());
    for (const { method, path } of protectedOps) {
      const res = await (http() as unknown as Record<string, (u: string) => request.Test>)[method]!(fill(path));
      expect([method, path, res.status]).toEqual([method, path, 401]);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
  });
});

describe('A01 – object-level authorization (IDOR): another citizen gets 404 for EVERY object operation', () => {
  const R = () => `/api/v1/reports/${submitted.id}`;
  const E = () => `${R()}/evidence/${submitted.evidenceId}`;
  const D = () => `/api/v1/reports/${draft.id}`;
  const DE = () => `${D()}/evidence/${draft.evidenceId}`;
  const matrix: [string, string, () => string, object?][] = [
    ['GET', 'report', R],
    ['PATCH', 'report', R, { version: 1, description: 'x' }],
    ['DELETE', 'report', R],
    ['POST', 'submit', () => `${R()}/submit`],
    ['GET', 'evidence list', () => `${R()}/evidence`],
    ['GET', 'evidence item', E],
    ['GET', 'download-url', () => `${E()}/download-url`],
    ['GET', 'thumbnail-url', () => `${E()}/thumbnail-url`],
    ['POST', 'add evidence', () => `${D()}/evidence`, photo().meta],
    ['DELETE', 'remove evidence', DE],
    ['POST', 'authorize upload', () => `${DE()}/uploads`],
    ['GET', 'upload state', () => `${DE()}/uploads/${uploadId}`],
    ['POST', 'complete upload', () => completePath],
    ['DELETE', 'abort upload', () => `${DE()}/uploads/${uploadId}`],
    ['PUT', 'proxy upload', () => `${DE()}/content`],
  ];

  it.each(matrix.map(([method, what, path, body]) => ({ method, what, path, body })))('$method $what', async ({ method, path, body }) => {
    const call = (http() as unknown as Record<string, (u: string) => request.Test>)[method.toLowerCase()]!(path()).set(bearer(attacker));
    const res = await (body ? call.send(body) : call);
    expect(res.status).toBe(404);
    expect(['REPORT_NOT_FOUND', 'NOT_FOUND', 'UPLOAD_NOT_FOUND']).toContain(res.body.error.code);
  });

  it('"not yours" and "does not exist" are indistinguishable (ids cannot be probed)', async () => {
    const ghost = randomUUID();
    const real = await http().get(`/api/v1/reports/${submitted.id}`).set(bearer(attacker)).expect(404);
    const none = await http().get(`/api/v1/reports/${ghost}`).set(bearer(attacker)).expect(404);
    expect(real.body.error.code).toBe(none.body.error.code);
    expect(Object.keys(real.body.error).sort()).toEqual(Object.keys(none.body.error).sort());
    expect(real.body.error.message.replace(submitted.id, 'ID')).toBe(none.body.error.message.replace(ghost, 'ID'));
  });

  it("cannot reach someone else's evidence through the attacker's OWN report id (cross-report id confusion)", async () => {
    for (const suffix of ['', '/download-url', '/thumbnail-url']) {
      await http().get(`/api/v1/reports/${attackerReport.id}/evidence/${submitted.evidenceId}${suffix}`).set(bearer(attacker)).expect(404);
    }
    const mix = await http().delete(`/api/v1/reports/${attackerReport.id}/evidence/${draft.evidenceId}`).set(bearer(attacker));
    expect(mix.status).toBe(404);
    // …and the victim's draft evidence is untouched
    expect((await withDb((c) => c.query('SELECT 1 FROM evidence WHERE id = $1', [draft.evidenceId]))).rowCount).toBe(1);
  });

  it("the attacker's list contains only the attacker's reports", async () => {
    const list = await http().get('/api/v1/reports').query({ pageSize: 100 }).set(bearer(attacker)).expect(200);
    const ids = list.body.data.map((r: { id: string }) => r.id);
    expect(ids).not.toContain(submitted.id);
    expect(ids).not.toContain(draft.id);
    await http().get('/api/v1/reports').query({ reporterId: randomUUID() }).set(bearer(attacker)).expect(403);
  });
});

describe('A01/A05 – role boundaries and privilege escalation', () => {
  it('reviewers and admins cannot create reports or upload evidence (CITIZEN-only), nor see drafts', async () => {
    for (const id of [reviewerOnly, admin]) {
      const roles = id === admin ? 'admin' : 'reviewer';
      const create = await http().post('/api/v1/reports').set({ ...bearer(id), 'idempotency-key': randomUUID() }).send(validReport());
      expect([roles, create.status]).toEqual([roles, id === admin ? 201 : 403]); // admin tokens here also carry CITIZEN (realistic: roles accumulate)
    }
    await http().post(`/api/v1/reports/${draft.id}/evidence/${draft.evidenceId}/uploads`).set(bearer(reviewerOnly)).expect(403);
    await http().get(`/api/v1/reports/${draft.id}`).set(bearer(reviewer)).expect(404);
    await http().get(`/api/v1/reports/${draft.id}/evidence`).set(bearer(admin)).expect(404);
  });

  it('a citizen cannot take reviewer decisions, even on their own report', async () => {
    const own = await submitReport(app.getHttpServer(), bearer(victim).authorization);
    const v = (await http().get(`/api/v1/reports/${own.id}`).set(bearer(victim))).body.data.version;
    for (const status of ['under_review', 'approved_for_review', 'rejected', 'closed', 'processing']) {
      const res = await http().patch(`/api/v1/reports/${own.id}`).set(bearer(victim)).send({ version: v, status, statusReason: 'x' });
      expect([status, [403, 422].includes(res.status)]).toEqual([status, true]);
    }
    expect((await withDb((c) => c.query(`SELECT status::text FROM reports WHERE id = $1`, [own.id]))).rows[0].status).toBe('SUBMITTED');
  });

  it('reviewers cannot edit report content, and cannot decide on drafts', async () => {
    const own = await submitReport(app.getHttpServer(), bearer(victim).authorization);
    const v = (await http().get(`/api/v1/reports/${own.id}`).set(bearer(reviewer))).body.data.version;
    await http().patch(`/api/v1/reports/${own.id}`).set(bearer(reviewer)).send({ version: v, description: 'rewritten by reviewer' }).expect(403);
    await http().patch(`/api/v1/reports/${draft.id}`).set(bearer(reviewer)).send({ version: 1, status: 'under_review' }).expect(404);
  });

  it('identity comes ONLY from the verified token: body, query and header claims are ignored or rejected', async () => {
    for (const extra of [{ reporterId: randomUUID() }, { userId: randomUUID() }, { roles: ['ADMIN'] }, { status: 'approved_for_review' }, { id: randomUUID() }, { trackingCode: 'TG-2026-000001' }, { submittedAt: new Date().toISOString() }]) {
      const res = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': randomUUID() }).send({ ...validReport({}, [photo()]), ...extra });
      expect([Object.keys(extra)[0], res.status]).toEqual([Object.keys(extra)[0], 400]);
    }
    const spoofed = await http()
      .post('/api/v1/reports')
      .set({ ...bearer(attacker), 'idempotency-key': randomUUID(), 'x-user-id': victim.sub, 'x-roles': 'ADMIN', 'x-forwarded-user': victim.email ?? 'v@x', 'x-auth-roles': 'REVIEWER' })
      .send(validReport({}, [photo()]))
      .expect(201);
    const owner = await withDb(async (c) => (await c.query(`SELECT u.external_subject FROM reports r JOIN users u ON u.id = r.reporter_id WHERE r.id = $1`, [spoofed.body.data.id])).rows[0].external_subject);
    expect(owner).toBe(attacker.sub);
    await http().get('/api/v1/reports').query({ reporterId: victim.sub }).set(bearer(attacker)).expect(403);
  });

  it('roles in the database are not authorization: changing the stored role grants nothing', async () => {
    await withDb((c) => c.query(`UPDATE users SET role = 'ADMIN' WHERE external_subject = $1`, [attacker.sub]));
    await http().patch(`/api/v1/reports/${submitted.id}`).set(bearer(attacker)).send({ version: 1, status: 'under_review' }).expect(404);
    await http().get(`/api/v1/reports/${submitted.id}`).set(bearer(attacker)).expect(404);
  });
});

describe('A03/A08 – injection and unsafe input', () => {
  it.each([
    ['status', "draft' OR '1'='1"],
    ['status', 'submitted; DROP TABLE reports'],
    ['sortBy', 'createdAt;DROP TABLE reports'],
    ['sortBy', '(select 1)'],
    ['sortOrder', 'asc,id'],
    ['category', "x' OR 1=1 --"],
    ['page', '-1'],
    ['page', '1e9999'],
    ['pageSize', '1000'],
    ['pageSize', '0'],
  ])('query %s=%s is rejected with 400 (no 500, no data)', async (key, value) => {
    const res = await http().get('/api/v1/reports').query({ [key]: value }).set(bearer(attacker));
    expect([key, value, res.status]).toEqual([key, value, 400]);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('SQL metacharacters in free text are stored literally (parameterised queries) and the schema survives', async () => {
    const payload = `'); DROP TABLE reports; --`;
    const res = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': randomUUID() }).send(validReport({ description: payload, location: { latitude: 41, longitude: 29, city: payload, district: '" OR ""="' } }, [photo()])).expect(201);
    expect(res.body.data.description).toBe(payload);
    expect(res.body.data.location.city).toBe(payload);
    expect((await withDb((c) => c.query(`SELECT to_regclass('public.reports') AS t`))).rows[0].t).toBe('reports');
  });

  it('prototype-pollution style bodies are rejected and pollute nothing', async () => {
    for (const body of ['{"__proto__":{"isAdmin":true}}', '{"constructor":{"prototype":{"isAdmin":true}}}']) {
      const res = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': randomUUID(), 'content-type': 'application/json' }).send(body);
      expect(res.status).toBe(400);
    }
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
  });

  it('path parameters must be UUIDs (traversal and junk → 400, never reaching the database or storage)', async () => {
    for (const bad of ['..%2F..%2Fetc%2Fpasswd', 'not-a-uuid', '1; select 1', '%00', '0'.repeat(300)]) {
      const res = await http().get(`/api/v1/reports/${bad}`).set(bearer(attacker));
      expect([bad.slice(0, 20), [400, 404].includes(res.status)]).toEqual([bad.slice(0, 20), true]);
    }
    await http().get(`/api/v1/reports/not-a-uuid/evidence/also-not`).set(bearer(attacker)).expect(400);
  });

  it('uploads are rejected for content types the API does not know (no 500)', async () => {
    const res = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': randomUUID(), 'content-type': 'text/plain' }).send('plain');
    expect(res.status).toBeLessThan(500);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('oversized JSON bodies are refused (413) before they are processed', async () => {
    const big = 'x'.repeat(200 * 1024);
    const res = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': randomUUID() }).send(validReport({ description: big }, [photo()]));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('A05 – HTTP hardening', () => {
  it('sets security headers on success AND error responses, hides the stack, forbids caching', async () => {
    for (const res of [await http().get('/api/v1/health'), await http().get('/api/v1/reports'), await http().get('/api/v1/nope')]) {
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['content-security-policy']).toBeTruthy();
      expect(res.headers['strict-transport-security']).toBeTruthy();
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['x-frame-options']).toBeTruthy();
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-correlation-id']).toBeTruthy();
    }
  });

  it('error bodies never contain stack traces, SQL, file paths or library names', async () => {
    const bodies = [
      (await http().get('/api/v1/reports/not-a-uuid').set(bearer(attacker))).text,
      (await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': 'bad' }).send({})).text,
      (await http().get('/api/v1/reports').set({ authorization: 'Bearer abc.def.ghi' })).text,
    ].join('\n');
    expect(bodies).not.toMatch(/\bat .*\(|node_modules|prisma|SELECT |INSERT |stack|ECONN|\/Users\//i);
  });

  it('CORS is off unless origins are configured: a foreign origin gets no allow-origin header', async () => {
    const res = await http().get('/api/v1/categories').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const pre = await http().options('/api/v1/reports').set({ Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' });
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('A04/A07 – evidence access cannot be obtained through storage URLs of other users', () => {
  it("another user cannot complete, abort or even see the state of the victim's upload", async () => {
    await http().post(completePath).set(bearer(attacker)).expect(404);
    await http().delete(`/api/v1/reports/${draft.id}/evidence/${draft.evidenceId}/uploads/${uploadId}`).set(bearer(attacker)).expect(404);
    await http().get(`/api/v1/reports/${draft.id}/evidence/${draft.evidenceId}/uploads/${uploadId}`).set(bearer(attacker)).expect(404);
  });

  it('the audit trail records evidence downloads with the actor (access audit) and never the URL', async () => {
    const before = Number((await withDb((c) => c.query(`SELECT count(*) FROM audit_logs WHERE action = 'evidence.download_authorized' AND entity_id = $1`, [submitted.evidenceId]))).rows[0].count);
    await http().get(`/api/v1/reports/${submitted.id}/evidence/${submitted.evidenceId}/download-url`).set(bearer(reviewer)).expect(200);
    const rows = (await withDb((c) => c.query(`SELECT actor_id, metadata::text AS m FROM audit_logs WHERE action = 'evidence.download_authorized' AND entity_id = $1`, [submitted.evidenceId]))).rows;
    expect(rows.length).toBe(before + 1);
    expect(rows.every((r) => r.actor_id && !/X-Amz|http/i.test(r.m))).toBe(true);
  });
});

describe('A04 – business-flow abuse', () => {
  it('a submitted report is immutable for its owner: no content edits, no new evidence, no cancellation', async () => {
    const own = await submitReport(app.getHttpServer(), bearer(victim).authorization);
    const detail = (await http().get(`/api/v1/reports/${own.id}`).set(bearer(victim))).body.data;
    await http().patch(`/api/v1/reports/${own.id}`).set(bearer(victim)).send({ version: detail.version, description: 'changed after submission' }).expect(422);
    await http().post(`/api/v1/reports/${own.id}/evidence`).set(bearer(victim)).send(photo().meta).expect(422);
    await http().delete(`/api/v1/reports/${own.id}`).set(bearer(victim)).expect(422);
    await http().delete(`/api/v1/reports/${own.id}/evidence/${detail.evidence[0].id}`).set(bearer(victim)).expect(422);
  });

  it('the same Idempotency-Key from two different users never exposes or merges reports', async () => {
    const key = randomUUID();
    const a = await http().post('/api/v1/reports').set({ ...bearer(victim), 'idempotency-key': key }).send(validReport({}, [photo()])).expect(201);
    const b = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': key }).send(validReport({}, [photo()])).expect(201);
    expect(a.body.data.id).not.toBe(b.body.data.id);
  });

  it('upload authorization cannot be farmed: attempts per evidence are capped', async () => {
    const d = await http().post('/api/v1/reports').set({ ...bearer(attacker), 'idempotency-key': randomUUID() }).send(validReport({}, [photo()])).expect(201);
    const path = `/api/v1/reports/${d.body.data.id}/evidence/${d.body.data.evidence[0].id}/uploads`;
    let last = 0;
    for (let i = 0; i < 22; i++) last = (await http().post(path).set(bearer(attacker))).status;
    expect(last).toBe(429);
    expect((await http().post(path).set(bearer(attacker))).body.error.code).toBe('UPLOAD_LIMIT_REACHED');
  });
});

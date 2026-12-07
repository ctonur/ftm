/**
 * HTTP integration tests: real AppModule + production pipeline (configureApp) + real
 * PostgreSQL/PostGIS test database, exercised with Supertest.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import { createTestApp, minutesAgo, photo, submitReport, validReport, withDb } from './helpers.js';
import { accessToken, newIdentity, type TestIdentity } from './token-factory.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NIL_UUID = '00000000-0000-4000-8000-000000000000';

let app: INestApplication<App>;
// Identities are Keycloak-style principals; the API learns who they are ONLY from signed tokens.
const citizen = newIdentity(['CITIZEN']);
const otherCitizen = newIdentity(['CITIZEN']);
const reviewer = newIdentity(['CITIZEN', 'REVIEWER']);
/** Local users.id for an identity (assigned by the API on first authenticated request). */
const localId = new Map<string, string>();

const http = () => request(app.getHttpServer());
const tokens = new Map<string, string>();
const as = (id: TestIdentity) => ({ authorization: `Bearer ${tokens.get(id.sub)}` });

async function login(id: TestIdentity): Promise<void> {
  tokens.set(id.sub, await accessToken(id));
  const me = await http().get('/api/v1/me').set(as(id)).expect(200);
  localId.set(id.sub, me.body.data.id);
}

/** A SUBMITTED report (draft → upload → submit). */
async function createReport(id: TestIdentity, overrides: Record<string, unknown> = {}) {
  return submitReport(app.getHttpServer(), as(id).authorization, overrides);
}

/** A DRAFT report (create only). */
async function createDraft(id: TestIdentity, overrides: Record<string, unknown> = {}) {
  const res = await http().post('/api/v1/reports').set({ ...as(id), 'idempotency-key': randomUUID() }).send(validReport(overrides));
  expect(res.status).toBe(201);
  return res.body.data as { id: string; version: number; trackingCode: string };
}

beforeAll(async () => {
  // Extensibility in practice: enabling a second category is a data change only.
  await withDb((c) => c.query(`UPDATE violation_categories SET enabled = true WHERE code = 'disabled_parking'`));
  app = await createTestApp();
  for (const id of [citizen, otherCitizen, reviewer]) await login(id);
});

afterAll(async () => {
  await withDb((c) => c.query(`UPDATE violation_categories SET enabled = false WHERE code = 'disabled_parking'`));
  await app?.close();
});

// ---------------------------------------------------------------------------
describe('GET /api/v1/health', () => {
  it('returns 200 with database and PostGIS up, in the standard envelope', async () => {
    const res = await http().get('/api/v1/health').expect(200);
    expect(res.body.data).toMatchObject({
      status: 'ok',
      version: '0.7.0',
      checks: { database: { status: 'up' }, postgis: { status: 'up', version: expect.stringMatching(/^3\./) }, storage: { status: 'up' } },
    });
    expect(res.body.meta.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('liveness endpoint does not touch the database', async () => {
    const res = await http().get('/api/v1/health/live').expect(200);
    expect(res.body).toEqual({ data: { status: 'ok' }, meta: { correlationId: expect.any(String) } });
  });
});

// ---------------------------------------------------------------------------
describe('correlation ids & response format', () => {
  it('echoes a valid client correlation id in header and body', async () => {
    const res = await http().get('/api/v1/health').set('x-correlation-id', 'mobile-req-0001').expect(200);
    expect(res.headers['x-correlation-id']).toBe('mobile-req-0001');
    expect(res.body.meta.correlationId).toBe('mobile-req-0001');
  });

  it('generates an id when the client sends an unsafe one', async () => {
    const res = await http().get('/api/v1/health').set('x-correlation-id', 'bad id with spaces').expect(200);
    expect(res.headers['x-correlation-id']).toMatch(UUID);
  });

  it('errors use the error envelope with a stable code', async () => {
    const res = await http().get('/api/v1/does-not-exist').expect(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String) }, meta: { correlationId: expect.any(String) } });
  });

  it('unversioned paths are not served (API versioning)', async () => {
    await http().get('/api/health').expect(404);
    await http().get('/api/v2/health').expect(404);
  });

  it('sets security headers', async () => {
    const res = await http().get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
describe('authentication basics (details in auth.int-spec.ts)', () => {
  it('rejects requests without a token', async () => {
    const res = await http().get('/api/v1/reports').expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('ignores the removed X-User-Id header entirely', async () => {
    const res = await http().get('/api/v1/reports').set('x-user-id', localId.get(citizen.sub)!).expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

// ---------------------------------------------------------------------------
describe('POST /api/v1/reports (draft creation)', () => {
  it('creates a DRAFT with location, evidence metadata, history and audit entry', async () => {
    const fx = photo();
    const res = await http().post('/api/v1/reports').set({ ...as(citizen), 'idempotency-key': randomUUID() }).send(validReport({}, [fx])).expect(201);
    const r = res.body.data;

    expect(r).toMatchObject({
      id: expect.stringMatching(UUID),
      trackingCode: expect.stringMatching(/^TG-\d{4}-\d{6}$/),
      category: 'illegal_parking',
      categoryLabel: 'Yanlış Park',
      status: 'draft',
      submittedAt: null,
      description: 'Kaldırıma park etmiş.',
      locationLabel: 'Fatih, İstanbul',
      version: 1,
      location: { latitude: 41.0082, longitude: 28.9784, accuracyM: 8.5, city: 'İstanbul', district: 'Fatih' },
      statusHistory: [{ fromStatus: null, toStatus: 'draft', reason: null }],
    });
    expect(r.evidence).toEqual([
      expect.objectContaining({
        kind: 'photo',
        status: 'pending_upload',
        verified: false,
        sha256: fx.meta.sha256,
        sizeBytes: fx.meta.sizeBytes,
        uploadPath: `/api/v1/reports/${r.id}/evidence/${r.evidence[0].id}/content`,
      }),
    ]);

    // Persisted as a real PostGIS point; storage key is server-generated; audit row exists.
    const db = await withDb(async (c) => ({
      point: (await c.query<{ wkt: string }>(`SELECT ST_AsText(l.point) AS wkt FROM reports r JOIN locations l ON l.id = r.location_id WHERE r.id = $1`, [r.id])).rows[0]?.wkt,
      key: (await c.query<{ k: string }>(`SELECT storage_key AS k FROM evidence WHERE report_id = $1`, [r.id])).rows[0]?.k,
      audit: (await c.query<{ action: string; actor_id: string; correlation_id: string }>(`SELECT action, actor_id, correlation_id FROM audit_logs WHERE entity_id = $1`, [r.id])).rows,
    }));
    expect(db.point).toBe('POINT(28.9784 41.0082)');
    expect(db.key).toMatch(new RegExp(`^reports/${r.id}/evidence/[0-9a-f-]{36}$`));
    expect(db.audit).toEqual([{ action: 'report.created', actor_id: localId.get(citizen.sub), correlation_id: res.body.meta.correlationId }]);
  });

  it('accepts a report without description', async () => {
    const res = await http()
      .post('/api/v1/reports')
      .set({ ...as(citizen), 'idempotency-key': randomUUID() })
      .send(validReport({ description: undefined }))
      .expect(201);
    expect(res.body.data).toMatchObject({ description: null });
  });

  it('issues unique, increasing tracking codes', async () => {
    const a = await createDraft(citizen);
    const b = await createDraft(citizen);
    expect(a.trackingCode).not.toBe(b.trackingCode);
    expect(b.trackingCode > a.trackingCode).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe('request validation', () => {
  const post = (body: unknown) => http().post('/api/v1/reports').set({ ...as(citizen), 'idempotency-key': randomUUID() }).send(body as object);
  const fieldsOf = (res: request.Response) => (res.body.error.details as { field?: string }[]).map((d) => d.field);

  it('rejects an empty body listing every missing field', async () => {
    const res = await post({}).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(fieldsOf(res)).toEqual(expect.arrayContaining(['category', 'incidentAt', 'location', 'evidence']));
  });

  it.each([
    ['unknown category', { category: 'speeding_ticket' }, 'category'],
    ['disabled category (not in Phase 4 catalogue)', { category: 'red_light' }, 'category'],
    ['malformed category code', { category: 'Red Light!' }, 'category'],
    ['no evidence', { evidence: [] }, 'evidence'],
    ['more evidence than the category allows (5)', { evidence: Array.from({ length: 6 }, () => photo().meta) }, 'evidence'],
    ['video without duration', { evidence: [{ kind: 'video', mimeType: 'video/mp4', sizeBytes: 10, sha256: 'b'.repeat(64) }] }, 'evidence.0.durationSeconds'],
    ['video longer than 60 s', { evidence: [{ kind: 'video', mimeType: 'video/mp4', sizeBytes: 10, sha256: 'b'.repeat(64), durationSeconds: 61 }] }, 'evidence.0.durationSeconds'],
    ['non-ISO date', { incidentAt: '14/11/2026' }, 'incidentAt'],
    ['latitude out of range', { location: { latitude: 91, longitude: 28 } }, 'location.latitude'],
    ['longitude out of range', { location: { latitude: 41, longitude: 181 } }, 'location.longitude'],
    ['description too long', { description: 'x'.repeat(2001) }, 'description'],
    ['bad sha256', { evidence: [{ kind: 'photo', mimeType: 'image/jpeg', sizeBytes: 1, sha256: 'xyz' }] }, 'evidence.0.sha256'],
    ['disallowed mime type', { evidence: [{ kind: 'photo', mimeType: 'application/x-msdownload', sizeBytes: 1, sha256: 'a'.repeat(64) }] }, 'evidence.0.mimeType'],
    ['oversized evidence', { evidence: [{ kind: 'video', mimeType: 'video/mp4', sizeBytes: 600 * 1024 * 1024, sha256: 'a'.repeat(64) }] }, 'evidence.0.sizeBytes'],
    ['too many evidence items', { evidence: Array.from({ length: 11 }, () => ({ kind: 'photo', mimeType: 'image/jpeg', sizeBytes: 1, sha256: 'a'.repeat(64) })) }, 'evidence'],
  ])('rejects %s', async (_name, override, field) => {
    const res = await post(validReport(override)).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(fieldsOf(res)).toContain(field);
  });

  it('rejects incident times in the future and older than 90 days', async () => {
    const future = await post(validReport({ incidentAt: new Date(Date.now() + 3_600_000).toISOString() })).expect(400);
    expect(future.body.error.details[0].message).toMatch(/future/);
    const old = await post(validReport({ incidentAt: minutesAgo(91 * 24 * 60) })).expect(400);
    expect(old.body.error.details[0].message).toMatch(/90 days/);
  });

  it('rejects unknown properties (mass-assignment guard)', async () => {
    const res = await post(validReport({ status: 'approved_for_review', reporterId: localId.get(otherCitizen.sub) })).expect(400);
    expect(fieldsOf(res)).toEqual(expect.arrayContaining(['status', 'reporterId']));
  });

  it('rejects malformed JSON with the error envelope', async () => {
    const res = await http().post('/api/v1/reports').set({ ...as(citizen), 'idempotency-key': randomUUID() }).set('content-type', 'application/json').send('{"category":').expect(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('does not persist anything for invalid requests', async () => {
    const before = await withDb(async (c) => Number((await c.query<{ n: string }>('SELECT count(*) AS n FROM reports')).rows[0]?.n));
    await post(validReport({ category: 'nope' })).expect(400);
    const after = await withDb(async (c) => Number((await c.query<{ n: string }>('SELECT count(*) AS n FROM reports')).rows[0]?.n));
    expect(after).toBe(before);
  });
});

// ---------------------------------------------------------------------------
describe('GET /api/v1/reports/:id', () => {
  it('returns the report to its reporter', async () => {
    const created = await createReport(citizen);
    const res = await http().get(`/api/v1/reports/${created.id}`).set(as(citizen)).expect(200);
    expect(res.body.data).toMatchObject({ id: created.id, trackingCode: created.trackingCode });
  });

  it('returns any report to a reviewer', async () => {
    const created = await createReport(citizen);
    await http().get(`/api/v1/reports/${created.id}`).set(as(reviewer)).expect(200);
  });

  it('returns 404 REPORT_NOT_FOUND for an unknown id', async () => {
    const res = await http().get(`/api/v1/reports/${NIL_UUID}`).set(as(citizen)).expect(404);
    expect(res.body.error.code).toBe('REPORT_NOT_FOUND');
  });

  it("returns 404 (not 403) for another citizen's report – no id probing", async () => {
    const created = await createReport(citizen);
    const res = await http().get(`/api/v1/reports/${created.id}`).set(as(otherCitizen)).expect(404);
    expect(res.body.error.code).toBe('REPORT_NOT_FOUND');
  });

  it('returns 400 for a non-UUID id', async () => {
    const res = await http().get('/api/v1/reports/123').set(as(citizen)).expect(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });
});

// ---------------------------------------------------------------------------
describe('GET /api/v1/reports (pagination & filtering)', () => {
  const pager = newIdentity(['CITIZEN']);

  beforeAll(async () => {
    await login(pager);
    for (let i = 0; i < 5; i++) {
      await createReport(pager, { category: i < 2 ? 'illegal_parking' : 'disabled_parking', incidentAt: minutesAgo(100 - i) });
    }
  });

  it('paginates with meta and stable ordering', async () => {
    const p1 = await http().get('/api/v1/reports?page=1&pageSize=2').set(as(pager)).expect(200);
    const p2 = await http().get('/api/v1/reports?page=2&pageSize=2').set(as(pager)).expect(200);
    const p3 = await http().get('/api/v1/reports?page=3&pageSize=2').set(as(pager)).expect(200);

    expect(p1.body.meta).toMatchObject({ page: 1, pageSize: 2, totalItems: 5, totalPages: 3 });
    expect([p1.body.data.length, p2.body.data.length, p3.body.data.length]).toEqual([2, 2, 1]);
    const ids = [...p1.body.data, ...p2.body.data, ...p3.body.data].map((r: { id: string }) => r.id);
    expect(new Set(ids).size).toBe(5);
  });

  it('defaults to page 1 / pageSize 20, newest first', async () => {
    const res = await http().get('/api/v1/reports').set(as(pager)).expect(200);
    expect(res.body.meta).toMatchObject({ page: 1, pageSize: 20, totalItems: 5 });
    const times = res.body.data.map((r: { submittedAt: string }) => r.submittedAt);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('returns an empty page beyond the last page', async () => {
    const res = await http().get('/api/v1/reports?page=99&pageSize=2').set(as(pager)).expect(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.totalItems).toBe(5);
  });

  it('filters by category and sorts by incidentAt', async () => {
    const res = await http().get('/api/v1/reports?category=illegal_parking&sortBy=incidentAt&sortOrder=asc').set(as(pager)).expect(200);
    expect(res.body.meta.totalItems).toBe(2);
    expect(res.body.data.every((r: { category: string }) => r.category === 'illegal_parking')).toBe(true);
    expect(res.body.data[0].incidentAt < res.body.data[1].incidentAt).toBe(true);
  });

  it.each([['pageSize=0'], ['pageSize=101'], ['page=0'], ['page=abc'], ['sortBy=password'], ['status=fined']])(
    'rejects invalid query %s',
    async (qs) => {
      const res = await http().get(`/api/v1/reports?${qs}`).set(as(pager)).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    },
  );

  it('drafts are hidden from lists unless their owner asks for them', async () => {
    const d = await createDraft(pager);
    const def = await http().get('/api/v1/reports?pageSize=100').set(as(pager)).expect(200);
    expect(def.body.data.map((r: { id: string }) => r.id)).not.toContain(d.id);
    const drafts = await http().get('/api/v1/reports?status=draft').set(as(pager)).expect(200);
    expect(drafts.body.data.map((r: { id: string }) => r.id)).toContain(d.id);
    await http().get(`/api/v1/reports?status=draft&reporterId=${localId.get(pager.sub)}`).set(as(reviewer)).expect(403);
    await http().delete(`/api/v1/reports/${d.id}`).set(as(pager)).expect(204);
  });

  it("citizens only see their own reports and cannot query others'", async () => {
    const own = await http().get('/api/v1/reports?pageSize=100').set(as(otherCitizen)).expect(200);
    expect(own.body.data.every((r: { id: string }) => r.id)).toBe(true);
    expect(own.body.meta.totalItems).toBe(0);
    await http().get(`/api/v1/reports?reporterId=${localId.get(pager.sub)}`).set(as(otherCitizen)).expect(403);
  });

  it('reviewers can filter by reporter', async () => {
    const res = await http().get(`/api/v1/reports?reporterId=${localId.get(pager.sub)}`).set(as(reviewer)).expect(200);
    expect(res.body.meta.totalItems).toBe(5);
  });
});

// ---------------------------------------------------------------------------
describe('PATCH /api/v1/reports/:id', () => {
  it('lets the reporter edit a DRAFT and bumps the version', async () => {
    const r = await createDraft(citizen);
    const res = await http()
      .patch(`/api/v1/reports/${r.id}`)
      .set(as(citizen))
      .send({ version: 1, category: 'disabled_parking', description: 'Güncellendi', location: { latitude: 39.92, longitude: 32.85, city: 'Ankara' } })
      .expect(200);
    expect(res.body.data).toMatchObject({
      category: 'disabled_parking',
      description: 'Güncellendi',
      version: 2,
      location: { latitude: 39.92, longitude: 32.85, city: 'Ankara', district: null },
      locationLabel: 'Ankara',
    });
  });

  it('rejects a stale version with 409 VERSION_CONFLICT', async () => {
    const r = await createDraft(citizen);
    await http().patch(`/api/v1/reports/${r.id}`).set(as(citizen)).send({ version: 1, description: 'first' }).expect(200);
    const res = await http().patch(`/api/v1/reports/${r.id}`).set(as(citizen)).send({ version: 1, description: 'second' }).expect(409);
    expect(res.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('requires version and at least one field', async () => {
    const r = await createDraft(citizen);
    expect((await http().patch(`/api/v1/reports/${r.id}`).set(as(citizen)).send({ description: 'x' }).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
    expect((await http().patch(`/api/v1/reports/${r.id}`).set(as(citizen)).send({ version: 1 }).expect(400)).body.error.code).toBe('VALIDATION_FAILED');
  });

  it('a draft cannot be submitted via PATCH (only via /submit with evidence checks)', async () => {
    const r = await createDraft(citizen);
    const res = await http().patch(`/api/v1/reports/${r.id}`).set(as(citizen)).send({ version: 1, status: 'submitted' }).expect(422);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('runs the full human review flow with status history and audit', async () => {
    const r = await createReport(citizen);
    let res = await http().patch(`/api/v1/reports/${r.id}`).set(as(reviewer)).send({ version: r.version, status: 'under_review' }).expect(200);
    res = await http()
      .patch(`/api/v1/reports/${r.id}`)
      .set(as(reviewer))
      .send({ version: res.body.data.version, status: 'rejected', statusReason: 'Plaka okunamıyor' })
      .expect(200);

    expect(res.body.data.status).toBe('rejected');
    expect(res.body.data.statusHistory.map((h: { toStatus: string }) => h.toStatus)).toEqual(['draft', 'submitted', 'under_review', 'rejected']);
    expect(res.body.data.statusHistory[3].reason).toBe('Plaka okunamıyor');

    const actions = await withDb(async (c) =>
      (await c.query<{ action: string }>(`SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY created_at`, [r.id])).rows.map((x) => x.action),
    );
    expect(actions).toEqual(['report.created', 'report.submitted', 'report.status_changed', 'report.status_changed']);
  });

  it('approval flow: under_review → approved_for_review → closed', async () => {
    const r = await createReport(citizen);
    let v = r.version;
    for (const status of ['under_review', 'approved_for_review', 'closed']) {
      const res = await http().patch(`/api/v1/reports/${r.id}`).set(as(reviewer)).send({ version: v, status }).expect(200);
      v = res.body.data.version;
      expect(res.body.data.status).toBe(status);
    }
  });

  it('forbids citizens from making review decisions', async () => {
    const r = await createReport(citizen);
    const res = await http().patch(`/api/v1/reports/${r.id}`).set(as(citizen)).send({ version: r.version, status: 'under_review' }).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects invalid transitions with 422', async () => {
    const r = await createReport(citizen);
    const res = await http().patch(`/api/v1/reports/${r.id}`).set(as(reviewer)).send({ version: r.version, status: 'closed' }).expect(422);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('does not allow setting the system "processing" status via the API', async () => {
    const r = await createReport(citizen);
    await http().patch(`/api/v1/reports/${r.id}`).set(as(reviewer)).send({ version: r.version, status: 'processing' }).expect(403);
  });

  it('freezes content once the report is submitted', async () => {
    const r = await createReport(citizen);
    const res = await http().patch(`/api/v1/reports/${r.id}`).set(as(citizen)).send({ version: r.version, description: 'late edit' }).expect(422);
    expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('reviewers cannot edit citizen content', async () => {
    const r = await createReport(citizen);
    await http().patch(`/api/v1/reports/${r.id}`).set(as(reviewer)).send({ version: r.version, description: 'edited' }).expect(403);
  });

  it("returns 404 for another citizen's report and for unknown ids", async () => {
    const r = await createDraft(citizen);
    await http().patch(`/api/v1/reports/${r.id}`).set(as(otherCitizen)).send({ version: 1, description: 'x' }).expect(404);
    await http().patch(`/api/v1/reports/${NIL_UUID}`).set(as(citizen)).send({ version: 1, description: 'x' }).expect(404);
  });

  it('a failed update changes nothing (transaction rollback)', async () => {
    const r = await createReport(citizen);
    await http().patch(`/api/v1/reports/${r.id}`).set(as(reviewer)).send({ version: r.version, status: 'closed' }).expect(422);
    const res = await http().get(`/api/v1/reports/${r.id}`).set(as(citizen)).expect(200);
    expect(res.body.data).toMatchObject({ status: 'submitted', version: r.version });
  });
});

// ---------------------------------------------------------------------------
describe('Swagger / OpenAPI', () => {
  it('serves Swagger UI', async () => {
    const res = await http().get('/api/docs').expect(200);
    expect(res.text).toMatch(/swagger-ui/i);
  });

  it('serves an OpenAPI document describing every endpoint', async () => {
    const res = await http().get('/api/docs/openapi.json').expect(200);
    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.info).toMatchObject({ title: 'Trafik Gözü API', version: '0.7.0' });
    expect(Object.keys(res.body.paths).sort()).toEqual([
      '/api/v1/categories',
      '/api/v1/health',
      '/api/v1/health/live',
      '/api/v1/me',
      '/api/v1/reports',
      '/api/v1/reports/{reportId}',
      '/api/v1/reports/{reportId}/evidence',
      '/api/v1/reports/{reportId}/evidence/{evidenceId}',
      '/api/v1/reports/{reportId}/evidence/{evidenceId}/content',
      '/api/v1/reports/{reportId}/evidence/{evidenceId}/download-url',
      '/api/v1/reports/{reportId}/evidence/{evidenceId}/thumbnail-url',
      '/api/v1/reports/{reportId}/evidence/{evidenceId}/uploads',
      '/api/v1/reports/{reportId}/evidence/{evidenceId}/uploads/{uploadId}',
      '/api/v1/reports/{reportId}/evidence/{evidenceId}/uploads/{uploadId}/complete',
      '/api/v1/reports/{reportId}/submit',
    ]);
    expect(res.body.components.securitySchemes).toHaveProperty('bearer');
    expect(res.body.paths['/api/v1/reports'].get.security).toEqual([{ bearer: [] }]);
    expect(Object.keys(res.body.paths['/api/v1/reports']).sort()).toEqual(['get', 'post']);
    expect(Object.keys(res.body.paths['/api/v1/reports/{reportId}']).sort()).toEqual(['delete', 'get', 'patch']);
    expect(res.body.components.schemas).toHaveProperty('CreateReportDto');
    expect(res.body.components.schemas).toHaveProperty('ErrorResponse');
  });
});

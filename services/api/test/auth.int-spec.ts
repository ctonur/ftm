/**
 * Authentication & authorization over HTTP (real AppModule, real DB), with tokens signed by the
 * in-memory test key. Covers: protected API, unauthorized access, invalid/expired JWT,
 * issuer/audience validation, role authorization and identity mapping.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { randomUUID } from 'node:crypto';
import { createTestApp, submitReport, validReport, withDb } from './helpers.js';
import { accessToken, newIdentity, TEST_ISSUER } from './token-factory.js';

let app: INestApplication<App>;
const http = () => request(app.getHttpServer());
const now = () => Math.floor(Date.now() / 1000);
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app?.close();
});

describe('protected API & unauthorized access', () => {
  it.each([
    ['GET', '/api/v1/me'],
    ['GET', '/api/v1/reports'],
    ['GET', '/api/v1/reports/00000000-0000-4000-8000-000000000000'],
    ['POST', '/api/v1/reports'],
    ['PATCH', '/api/v1/reports/00000000-0000-4000-8000-000000000000'],
  ])('%s %s requires a token (401 UNAUTHORIZED)', async (method, path) => {
    const res = await http()[method.toLowerCase() as 'get'](path).expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('public endpoints stay public', async () => {
    await http().get('/api/v1/health').expect(200);
    await http().get('/api/v1/health/live').expect(200);
    await http().get('/api/docs/openapi.json').expect(200);
  });

  it.each([
    ['non-bearer scheme', 'Basic dXNlcjpwYXNz'],
    ['bearer without token', 'Bearer '],
    ['not a JWT', 'Bearer abc.def'],
  ])('rejects a malformed Authorization header (%s)', async (_n, header) => {
    const res = await http().get('/api/v1/me').set('authorization', header).expect(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });
});

describe('JWT validation', () => {
  const id = newIdentity(['CITIZEN']);

  it('accepts a valid token', async () => {
    await http().get('/api/v1/me').set(auth(await accessToken(id))).expect(200);
  });

  it('rejects an expired token with TOKEN_EXPIRED', async () => {
    const t = await accessToken(id, { iat: now() - 900, exp: now() - 600 });
    const res = await http().get('/api/v1/me').set(auth(t)).expect(401);
    expect(res.body.error).toMatchObject({ code: 'TOKEN_EXPIRED', message: 'Access token has expired.' });
  });

  it('rejects a token from another issuer', async () => {
    const res = await http().get('/api/v1/me').set(auth(await accessToken(id, { iss: 'http://evil.example/realms/trafik-gozu' }))).expect(401);
    expect(res.body.error).toMatchObject({ code: 'TOKEN_INVALID', message: expect.stringMatching(/iss/) });
  });

  it('rejects a token for another audience', async () => {
    const res = await http().get('/api/v1/me').set(auth(await accessToken(id, { aud: 'some-other-api' }))).expect(401);
    expect(res.body.error).toMatchObject({ code: 'TOKEN_INVALID', message: expect.stringMatching(/aud/) });
  });

  it('rejects a tampered token (signature)', async () => {
    const [h, , s] = (await accessToken(id)).split('.');
    const forged = Buffer.from(JSON.stringify({ iss: TEST_ISSUER, aud: 'trafik-gozu-api', sub: id.sub, typ: 'Bearer', realm_access: { roles: ['ADMIN'] }, iat: now(), exp: now() + 300 })).toString('base64url');
    const res = await http().get('/api/v1/me').set(auth(`${h}.${forged}.${s}`)).expect(401);
    expect(res.body.error.code).toBe('TOKEN_INVALID');
  });

  it('rejects ID tokens used as access tokens', async () => {
    await http().get('/api/v1/me').set(auth(await accessToken(id, { typ: 'ID' }))).expect(401);
  });

  it('never leaks verification internals in the response', async () => {
    const res = await http().get('/api/v1/me').set(auth(await accessToken(id, { iss: 'http://evil.example' }))).expect(401);
    expect(JSON.stringify(res.body)).not.toMatch(/evil\.example|stack|jose/i);
  });
});

describe('identity mapping (sub → users)', () => {
  it('provisions a user on first request and reuses it afterwards (by sub, not e-mail)', async () => {
    const id = newIdentity(['CITIZEN'], { name: 'Ayşe Yılmaz' });
    const first = await http().get('/api/v1/me').set(auth(await accessToken(id))).expect(200);
    expect(first.body.data).toMatchObject({ email: id.email, fullName: 'Ayşe Yılmaz', roles: ['CITIZEN'], identityProvider: null, emailVerified: true });

    const second = await http().get('/api/v1/me').set(auth(await accessToken(id))).expect(200);
    expect(second.body.data.id).toBe(first.body.data.id);

    const rows = await withDb(async (c) => (await c.query('SELECT external_subject, email FROM users WHERE id = $1', [first.body.data.id])).rows);
    expect(rows).toEqual([{ external_subject: id.sub, email: id.email }]);
  });

  it('records the brokered identity provider (Google)', async () => {
    const id = newIdentity(['CITIZEN'], { identityProvider: 'google' });
    const res = await http().get('/api/v1/me').set(auth(await accessToken(id))).expect(200);
    expect(res.body.data.identityProvider).toBe('google');
  });

  it('does not let a different subject take over an existing e-mail (409, no silent merge)', async () => {
    const original = newIdentity(['CITIZEN']);
    await http().get('/api/v1/me').set(auth(await accessToken(original))).expect(200);
    const impostor = newIdentity(['CITIZEN'], { email: original.email });
    const res = await http().get('/api/v1/me').set(auth(await accessToken(impostor))).expect(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  it('links a legacy (pre-auth) user row only when the IdP verified the e-mail', async () => {
    const email = `legacy-${Date.now()}@test.local`;
    const legacyId = await withDb(async (c) =>
      (await c.query<{ id: string }>(`INSERT INTO users (email, full_name, updated_at) VALUES ($1, 'Legacy', now()) RETURNING id`, [email])).rows[0]!.id,
    );

    // Unverified e-mail: must NOT claim the row.
    const unverified = newIdentity(['CITIZEN'], { email });
    const denied = await http().get('/api/v1/me').set(auth(await accessToken(unverified, { email_verified: false }))).expect(409);
    expect(denied.body.error.code).toBe('CONFLICT');

    // Verified e-mail: claims the row (same users.id), audited.
    const verified = newIdentity(['CITIZEN'], { email });
    const me = await http().get('/api/v1/me').set(auth(await accessToken(verified))).expect(200);
    expect(me.body.data.id).toBe(legacyId);
    const db = await withDb(async (c) => ({
      sub: (await c.query('SELECT external_subject FROM users WHERE id = $1', [legacyId])).rows[0]?.external_subject,
      audit: (await c.query(`SELECT action FROM audit_logs WHERE entity_id = $1`, [legacyId])).rows.map((r) => r.action),
    }));
    expect(db).toEqual({ sub: verified.sub, audit: ['user.linked_to_identity'] });

    // Once linked, another subject with the same verified e-mail cannot take it over.
    await http().get('/api/v1/me').set(auth(await accessToken(newIdentity(['CITIZEN'], { email })))).expect(409);
  });

  it('handles concurrent first requests for the same subject (one user row)', async () => {
    const id = newIdentity(['CITIZEN']);
    const t = await accessToken(id);
    const results = await Promise.all(Array.from({ length: 5 }, () => http().get('/api/v1/me').set(auth(t))));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
  });

  it('client-supplied identifiers cannot impersonate another user', async () => {
    const victim = newIdentity(['CITIZEN']);
    const victimMe = await http().get('/api/v1/me').set(auth(await accessToken(victim))).expect(200);
    const victimReport = { body: { data: await submitReport(app.getHttpServer(), `Bearer ${await accessToken(victim)}`) } };

    const attacker = newIdentity(['CITIZEN']);
    const t = await accessToken(attacker);
    // Header and body identifiers are ignored / rejected; only the token's sub counts.
    await http().get(`/api/v1/reports/${victimReport.body.data.id}`).set(auth(t)).set('x-user-id', victimMe.body.data.id).expect(404);
    await http().post('/api/v1/reports').set({ ...auth(t), 'idempotency-key': randomUUID() }).send(validReport({ reporterId: victimMe.body.data.id })).expect(400);
    const list = await http().get(`/api/v1/reports?reporterId=${victimMe.body.data.id}`).set(auth(t)).expect(403);
    expect(list.body.error.code).toBe('FORBIDDEN');
  });

  it('deactivated (soft-deleted) users are refused even with a valid token', async () => {
    const id = newIdentity(['CITIZEN']);
    const me = await http().get('/api/v1/me').set(auth(await accessToken(id))).expect(200);
    await withDb((c) => c.query('UPDATE users SET deleted_at = now() WHERE id = $1', [me.body.data.id]));
    const res = await http().get('/api/v1/me').set(auth(await accessToken(id))).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('role authorization', () => {
  it('a token without any application role is forbidden', async () => {
    const id = newIdentity(['CITIZEN']);
    const t = await accessToken(id, { realm_access: { roles: ['offline_access', 'default-roles-trafik-gozu'] } });
    const res = await http().get('/api/v1/reports').set(auth(t)).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('only CITIZEN can submit reports (reviewer-only token → 403)', async () => {
    const reviewerOnly = newIdentity(['REVIEWER']);
    const res = await http().post('/api/v1/reports').set({ ...auth(await accessToken(reviewerOnly)), 'idempotency-key': randomUUID() }).send(validReport()).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('REVIEWER and ADMIN can see all reports; CITIZEN only own', async () => {
    const author = newIdentity(['CITIZEN']);
    const reportId = (await submitReport(app.getHttpServer(), `Bearer ${await accessToken(author)}`)).id;

    for (const roles of [['REVIEWER'], ['ADMIN']] as const) {
      await http().get(`/api/v1/reports/${reportId}`).set(auth(await accessToken(newIdentity([...roles])))).expect(200);
    }
    await http().get(`/api/v1/reports/${reportId}`).set(auth(await accessToken(newIdentity(['CITIZEN'])))).expect(404);
  });

  it('review decisions require REVIEWER/ADMIN from the token, regardless of the DB role column', async () => {
    const author = newIdentity(['CITIZEN']);
    const { id: reportId, version } = await submitReport(app.getHttpServer(), `Bearer ${await accessToken(author)}`);

    // Elevate the DB snapshot only: must NOT grant anything.
    const sneaky = newIdentity(['CITIZEN']);
    const me = await http().get('/api/v1/me').set(auth(await accessToken(sneaky))).expect(200);
    await withDb((c) => c.query(`UPDATE users SET role = 'ADMIN' WHERE id = $1`, [me.body.data.id]));
    await http().patch(`/api/v1/reports/${reportId}`).set(auth(await accessToken(sneaky))).send({ version, status: 'under_review' }).expect(404);

    const admin = newIdentity(['ADMIN']);
    const res = await http().patch(`/api/v1/reports/${reportId}`).set(auth(await accessToken(admin))).send({ version, status: 'under_review' }).expect(200);
    expect(res.body.data.status).toBe('under_review');
  });

  it('role changes take effect with the next token (no stale DB roles)', async () => {
    const person = newIdentity(['CITIZEN']);
    const asCitizen = await http().get('/api/v1/me').set(auth(await accessToken(person))).expect(200);
    expect(asCitizen.body.data.roles).toEqual(['CITIZEN']);
    const promoted = { ...person, roles: ['CITIZEN', 'REVIEWER'] as ('CITIZEN' | 'REVIEWER')[] };
    const asReviewer = await http().get('/api/v1/me').set(auth(await accessToken(promoted))).expect(200);
    expect(asReviewer.body.data.roles).toEqual(['CITIZEN', 'REVIEWER']);
    // …and demotion too
    const again = await http().get('/api/v1/me').set(auth(await accessToken(person))).expect(200);
    expect(again.body.data.roles).toEqual(['CITIZEN']);
  });
});

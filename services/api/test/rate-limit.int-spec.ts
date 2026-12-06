/**
 * Rate limiting (ADR-0013). Separate file: limits are read from the environment when the app is created, so they are
 * lowered BEFORE the dynamic import. Each test uses its own client address through X-Forwarded-For (TRUST_PROXY_HOPS=1),
 * which also proves the proxy-trust setting.
 */
import request from 'supertest';

process.env.RATE_LIMIT_IP_PER_MINUTE = '40';
process.env.RATE_LIMIT_USER_PER_MINUTE = '6';
process.env.RATE_LIMIT_WRITE_PER_MINUTE = '3';
process.env.TRUST_PROXY_HOPS = '1';
const { createTestApp, photo, validReport, withDb } = await import('./helpers.js');
const { accessToken, newIdentity } = await import('./token-factory.js');

let app: Awaited<ReturnType<typeof createTestApp>>;
const alice = newIdentity(['CITIZEN']);
const bob = newIdentity(['CITIZEN']);
let aliceAuth: string;
let bobAuth: string;
const http = () => request(app.getHttpServer());
let n = 10;
const ip = () => `198.51.100.${n++}`; // documentation range, one address per call site

beforeAll(async () => {
  app = await createTestApp();
  aliceAuth = `Bearer ${await accessToken(alice)}`;
  bobAuth = `Bearer ${await accessToken(bob)}`;
  for (const a of [aliceAuth, bobAuth]) await http().get('/api/v1/me').set({ authorization: a, 'x-forwarded-for': ip() }).expect(200);
});
afterAll(async () => {
  await app?.close();
});

describe('per-user budget (after authentication)', () => {
  it('answers 429 with the standard envelope, Retry-After and RateLimit-* headers once the budget is used up', async () => {
    const client = ip();
    const get = () => http().get('/api/v1/reports').set({ authorization: aliceAuth, 'x-forwarded-for': client });
    const remaining: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await get().expect(200);
      expect(r.headers['ratelimit-limit']).toBe('6');
      remaining.push(Number(r.headers['ratelimit-remaining']));
    }
    expect(remaining).toEqual([5, 4, 3, 2, 1, 0]);

    const blocked = await get().expect(429);
    expect(blocked.body.error).toMatchObject({ code: 'RATE_LIMITED', message: expect.stringMatching(/too many requests/i) });
    expect(blocked.body.meta.correlationId).toBeTruthy();
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(blocked.headers['ratelimit-remaining']).toBe('0');
  });

  it('is per user: another user is not affected', async () => {
    const client = ip();
    for (let i = 0; i < 7; i++) await http().get('/api/v1/reports').set({ authorization: aliceAuth, 'x-forwarded-for': client });
    await http().get('/api/v1/reports').set({ authorization: bobAuth, 'x-forwarded-for': client }).expect(200);
  });

  it('is per route: exhausting one route leaves the others available', async () => {
    const client = ip();
    for (let i = 0; i < 8; i++) await http().get('/api/v1/reports').set({ authorization: bobAuth, 'x-forwarded-for': client });
    await http().get('/api/v1/reports').set({ authorization: bobAuth, 'x-forwarded-for': client }).expect(429);
    await http().get('/api/v1/me').set({ authorization: bobAuth, 'x-forwarded-for': client }).expect(200);
  });

  it('expensive routes use the stricter "write" budget (3/min here)', async () => {
    const client = ip();
    const create = () =>
      http()
        .post('/api/v1/reports')
        .set({ authorization: aliceAuth, 'x-forwarded-for': client, 'idempotency-key': crypto.randomUUID() })
        .send(validReport({}, [photo()]));
    for (let i = 0; i < 3; i++) await create().expect(201);
    const blocked = await create().expect(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['ratelimit-limit']).toBe('3');
  });

  it('a rejected request creates nothing (idempotent replays and the blocked call leave exactly one report)', async () => {
    const client = ip();
    const carol = newIdentity(['CITIZEN']);
    const carolAuth = `Bearer ${await accessToken(carol)}`;
    await http().get('/api/v1/me').set({ authorization: carolAuth, 'x-forwarded-for': ip() }).expect(200);
    const key = crypto.randomUUID();
    const send = () => http().post('/api/v1/reports').set({ authorization: carolAuth, 'x-forwarded-for': client, 'idempotency-key': key }).send(validReport({}, [photo()]));
    for (let i = 0; i < 3; i++) await send();
    await send().expect(429);
    const count = await withDb(async (c) => Number((await c.query(`SELECT count(*) FROM reports r JOIN users u ON u.id = r.reporter_id WHERE u.external_subject = $1`, [carol.sub])).rows[0].count));
    expect(count).toBe(1);
  });
});

describe('per-IP budget (before authentication)', () => {
  it('cuts off unauthenticated floods BEFORE any token is verified (401 first, then 429)', async () => {
    const attacker = ip();
    const statuses: number[] = [];
    for (let i = 0; i < 45; i++) statuses.push((await http().get('/api/v1/reports').set({ authorization: 'Bearer not.a.token', 'x-forwarded-for': attacker })).status);
    expect(statuses.slice(0, 40).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(40).every((s) => s === 429)).toBe(true);
    // a different address is not affected
    await http().get('/api/v1/reports').set({ authorization: 'Bearer x', 'x-forwarded-for': ip() }).expect(401);
  });

  it('is shared by all routes of one address (one bucket, not one per route)', async () => {
    const client = ip();
    for (let i = 0; i < 20; i++) await http().get('/api/v1/reports').set({ authorization: 'Bearer x', 'x-forwarded-for': client }).expect(401);
    for (let i = 0; i < 20; i++) await http().get('/api/v1/me').set({ authorization: 'Bearer x', 'x-forwarded-for': client }).expect(401);
    // a route this address has never used is already blocked: the 40 requests above shared ONE budget
    await http().get('/api/v1/categories').set({ 'x-forwarded-for': client }).expect(429);
  });

  it('trusts X-Forwarded-For only as far as configured (the LAST entry is the proxy-appended, trusted one)', async () => {
    const real = ip();
    for (let i = 0; i < 41; i++) await http().get('/api/v1/reports').set({ authorization: 'Bearer x', 'x-forwarded-for': `203.0.113.${i % 250}, ${real}` });
    // spoofing the first entry did not buy a fresh budget – the limit follows the trusted (last) entry
    await http().get('/api/v1/reports').set({ authorization: 'Bearer x', 'x-forwarded-for': `203.0.113.99, ${real}` }).expect(429);
  });

  it('never throttles health probes', async () => {
    const client = ip();
    for (let i = 0; i < 60; i++) await http().get('/api/v1/health/live').set({ 'x-forwarded-for': client }).expect(200);
    await http().get('/api/v1/health').set({ 'x-forwarded-for': client }).expect(200);
  });
});

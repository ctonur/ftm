/**
 * Observability foundation: W3C trace context, Prometheus metrics on an internal port, structured error envelope.
 * The metrics port is chosen before the app is created (config is read at startup).
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';

const METRICS_PORT = 24000 + Math.floor(Math.random() * 5000);
process.env.TEST_METRICS_PORT = String(METRICS_PORT);
process.env.METRICS_PORT = String(METRICS_PORT);
const { createTestApp, photo, submitReport } = await import('./helpers.js');
const { accessToken, newIdentity } = await import('./token-factory.js');

let app: Awaited<ReturnType<typeof createTestApp>>;
const citizen = newIdentity(['CITIZEN']);
let auth: Record<string, string>;
const http = () => request(app.getHttpServer());
const metrics = async () => {
  const res = await fetch(`http://127.0.0.1:${METRICS_PORT}/metrics`);
  return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() };
};
const TID = '4bf92f3577b34da6a3ce929d0e0e4736';

beforeAll(async () => {
  app = await createTestApp();
  await app.listen(0, '127.0.0.1'); // onApplicationBootstrap (metrics server) runs on listen/init
  auth = { authorization: `Bearer ${await accessToken(citizen)}` };
  await http().get('/api/v1/me').set(auth).expect(200);
});
afterAll(async () => {
  await app?.close();
});

describe('W3C trace context', () => {
  it('joins the caller\'s trace: the trace id from `traceparent` is returned as X-Trace-Id', async () => {
    const res = await http().get('/api/v1/health/live').set('traceparent', `00-${TID}-00f067aa0ba902b7-01`).expect(200);
    expect(res.headers['x-trace-id']).toBe(TID);
    expect(res.headers['x-correlation-id']).toBeTruthy();
  });

  it('starts a new trace when the header is missing, malformed, or an injection attempt', async () => {
    const seen = new Set<string>();
    for (const tp of [undefined, 'garbage', `00-${'0'.repeat(32)}-00f067aa0ba902b7-01`, `00-${TID}-00f067aa0ba902b7-01-extra`, 'x'.repeat(2000)]) {
      const r = http().get('/api/v1/health/live');
      const res = await (tp ? r.set('traceparent', tp) : r).expect(200);
      expect(res.headers['x-trace-id']).toMatch(/^[0-9a-f]{32}$/);
      expect(res.headers['x-trace-id']).not.toBe(TID);
      seen.add(res.headers['x-trace-id']!);
    }
    expect(seen.size).toBe(5); // every request got its own trace
  });

  it('error responses carry the trace and correlation ids too', async () => {
    const res = await http().get(`/api/v1/reports/${randomUUID()}`).set({ ...auth, traceparent: `00-${TID}-00f067aa0ba902b7-01` }).expect(404);
    expect(res.headers['x-trace-id']).toBe(TID);
    expect(res.body.meta.correlationId).toBe(res.headers['x-correlation-id']);
  });
});

describe('Prometheus metrics', () => {
  it('are served on the dedicated port, in the Prometheus text format, with process metrics', async () => {
    const m = await metrics();
    expect(m.status).toBe(200);
    expect(m.type).toMatch(/text\/plain/);
    expect(m.text).toMatch(/^# TYPE tg_api_process_cpu_user_seconds_total counter/m);
    expect(m.text).toMatch(/tg_api_nodejs_eventloop_lag_seconds/);
  });

  it('are NOT reachable through the public API port', async () => {
    for (const path of ['/metrics', '/api/metrics', '/api/v1/metrics']) await http().get(path).set(auth).expect(404);
  });

  it('the metrics port serves nothing else (no other path, no writes)', async () => {
    expect((await fetch(`http://127.0.0.1:${METRICS_PORT}/`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${METRICS_PORT}/metrics`, { method: 'POST', body: 'x' })).status).toBe(404);
  });

  it('count requests by route PATTERN and status class – never by raw URL, id or user', async () => {
    const id = randomUUID();
    await http().get(`/api/v1/reports/${id}`).set(auth).expect(404);
    await http().get('/api/v1/nope-such-route').expect(404);
    const text = (await metrics()).text;
    expect(text).toMatch(/http_server_request_duration_seconds_count\{[^}]*route="\/api\/v1\/reports\/:reportId"[^}]*status_class="4xx"/);
    const routes = [...text.matchAll(/http_server_request_duration_seconds_count\{[^}]*route="([^"]+)"[^}]*status_class="4xx"/g)].map((m) => m[1]);
    expect(routes).toContain('unmatched');
    expect(text).not.toContain(id);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(text).not.toContain(citizen.sub);
    expect(text).not.toMatch(/@/);
  });

  it('count business events: uploads, verified evidence, thumbnails and submitted reports', async () => {
    const value = (text: string, name: string, labels = '') => Number(new RegExp(`^${name}${labels ? `\\{[^}]*${labels}[^}]*\\}` : ''}\\s+([0-9.e+]+)`, 'm').exec(text)?.[1] ?? 0);
    const before = (await metrics()).text;
    await submitReport(app.getHttpServer(), auth.authorization!, {}, [photo()]);
    await app.get((await import('../src/modules/evidence/thumbnail.service.js')).ThumbnailService).idle();
    const after = (await metrics()).text;
    expect(value(after, 'tg_reports_submitted_total')).toBe(value(before, 'tg_reports_submitted_total') + 1);
    expect(value(after, 'tg_evidence_verification_total', 'result="verified"')).toBe(value(before, 'tg_evidence_verification_total', 'result="verified"') + 1);
    expect(value(after, 'tg_upload_authorizations_total', 'mode="single"')).toBe(value(before, 'tg_upload_authorizations_total', 'mode="single"') + 1);
    expect(value(after, 'tg_evidence_verified_bytes_total')).toBeGreaterThan(value(before, 'tg_evidence_verified_bytes_total'));
    expect(after).toMatch(/tg_thumbnail_jobs_total\{result="(skipped|failed|ready)"\}/); // the fixture is not a decodable image: skipped/failed is fine here
  });
});

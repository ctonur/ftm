/**
 * Signed URL expiration (Phase 5). Separate file on purpose: the URL lifetimes are read from the
 * environment when AppModule is first imported, so they are shortened BEFORE the dynamic import.
 * MinIO itself enforces the expiry (X-Amz-Date + X-Amz-Expires are part of the signature).
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';

process.env.UPLOAD_URL_TTL_SECONDS = '2';
process.env.DOWNLOAD_URL_TTL_SECONDS = '2';
const { createTestApp, photo, putPresigned, submitReport, validReport, video, uploadAllParts } = await import('./helpers.js');
const { accessToken, newIdentity } = await import('./token-factory.js');
type UploadAuthorization = import('./helpers.js').UploadAuthorization;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const citizen = newIdentity(['CITIZEN']);
let app: Awaited<ReturnType<typeof createTestApp>>;
let authorization: string;
const api = () => request(app.getHttpServer());

beforeAll(async () => {
  app = await createTestApp();
  authorization = `Bearer ${await accessToken(citizen)}`;
  await api().get('/api/v1/me').set({ authorization }).expect(200);
});

afterAll(async () => {
  await app?.close();
});

describe('signed URL expiration', () => {
  it('an expired upload URL is refused by storage; a fresh URL for the same upload reference works', async () => {
    const fx = photo();
    const created = await api().post('/api/v1/reports').set({ authorization, 'idempotency-key': randomUUID() }).send(validReport({}, [fx])).expect(201);
    const d = created.body.data;
    const a = (await api().post(d.evidence[0].uploadsPath).set({ authorization }).expect(201)).body.data as UploadAuthorization;
    expect(new URL(a.url!).searchParams.get('X-Amz-Expires')).toBe('2');
    expect(new Date(a.urlExpiresAt!).getTime() - Date.now()).toBeLessThanOrEqual(2000);

    await sleep(3000);
    const late = await putPresigned(a.url!, fx.bytes);
    expect(late.status).toBe(403);
    expect(late.text).toMatch(/expired/i);

    // Upload reference still valid → re-issue URL and finish.
    const fresh = (await api().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0].id}/uploads/${a.uploadId}`).set({ authorization }).expect(200))
      .body.data as UploadAuthorization;
    expect(fresh.url).not.toBe(a.url);
    expect((await putPresigned(fresh.url!, fx.bytes)).status).toBe(200);
    await api().post(a.completePath).set({ authorization }).expect(200);
  });

  it('expired multipart part URLs are refused; resuming issues new URLs only for missing parts', async () => {
    const fx = video(20, 11 * 1024 * 1024); // 3 parts of 5 MiB
    const created = await api().post('/api/v1/reports').set({ authorization, 'idempotency-key': randomUUID() }).send(validReport({}, [fx])).expect(201);
    const d = created.body.data;
    const a = (await api().post(d.evidence[0].uploadsPath).set({ authorization }).expect(201)).body.data as UploadAuthorization;
    const part = (n: number) => fx.bytes.subarray((n - 1) * a.partSize!, n * a.partSize!);
    expect((await putPresigned(a.parts[0]!.url, part(1))).status).toBe(200);
    await sleep(3000);
    expect((await putPresigned(a.parts[1]!.url, part(2))).status).toBe(403);

    const fresh = (await api().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0].id}/uploads/${a.uploadId}`).set({ authorization }).expect(200))
      .body.data as UploadAuthorization;
    expect(fresh.parts.map((p) => p.partNumber)).toEqual([2, 3]);
    await uploadAllParts(fresh, fx.bytes);
    await api().post(a.completePath).set({ authorization }).expect(200);
  }, 30_000);

  it('an expired download URL is refused', async () => {
    const r = await submitReport(app.getHttpServer(), authorization);
    const detail = (await api().get(`/api/v1/reports/${r.id}`).set({ authorization })).body.data;
    const dl = (await api().get(`/api/v1/reports/${r.id}/evidence/${detail.evidence[0].id}/download-url`).set({ authorization }).expect(200)).body.data;
    expect((await fetch(dl.url)).status).toBe(200);
    await sleep(3000);
    const late = await fetch(dl.url);
    expect(late.status).toBe(403);
    expect(await late.text()).toMatch(/expired/i);
  });
});

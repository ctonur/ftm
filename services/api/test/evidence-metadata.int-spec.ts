/**
 * Evidence metadata and management read APIs (Phase 5 hardening): server-measured media properties, deterministic ordering,
 * list/get endpoints, and durability of the derived-preview job.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ThumbnailService } from '../src/modules/evidence/thumbnail.service.js';
import { createTestApp, directUpload, fixture, photo, realJpeg, validReport, video, withDb, type EvidenceFixture } from './helpers.js';
import { accessToken, newIdentity } from './token-factory.js';

let app: INestApplication<App>;
const citizen = newIdentity(['CITIZEN']);
const other = newIdentity(['CITIZEN']);
const reviewer = newIdentity(['CITIZEN', 'REVIEWER']);
const tokens = new Map<string, string>();
const bearer = (id: { sub: string }) => ({ authorization: `Bearer ${tokens.get(id.sub)}` });
const http = () => request(app.getHttpServer());

async function draftWith(items: EvidenceFixture[]) {
  const res = await http().post('/api/v1/reports').set({ ...bearer(citizen), 'idempotency-key': randomUUID() }).send(validReport({}, items)).expect(201);
  return res.body.data as { id: string; evidence: { id: string; sha256: string }[] };
}

beforeAll(async () => {
  app = await createTestApp();
  for (const id of [citizen, other, reviewer]) {
    tokens.set(id.sub, await accessToken(id));
    await http().get('/api/v1/me').set(bearer(id)).expect(200);
  }
});
afterAll(async () => {
  await app?.get(ThumbnailService).idle();
  await app?.close();
});

describe('media properties measured by the server', () => {
  it('video: duration, resolution and frame rate come from the container, not from the device', async () => {
    const fx = video(18, 200 * 1024, { track: { width: 1920, height: 1080, fps: 30 } });
    const d = await draftWith([fx]);
    const ev = await directUpload(app.getHttpServer(), bearer(citizen).authorization, d.id, d.evidence[0]!.id, fx.bytes);
    expect(ev).toMatchObject({ durationSeconds: 18, width: 1920, height: 1080, fps: 30, mimeType: 'video/mp4', sizeBytes: fx.bytes.length, sha256: fx.meta.sha256 });
    const row = (await withDb((c) => c.query(`SELECT duration_ms, width, height, fps::float8 AS fps FROM evidence WHERE id = $1`, [d.evidence[0]!.id]))).rows[0];
    expect(row).toEqual({ duration_ms: 18000, width: 1920, height: 1080, fps: 30 });
  });

  it('video: a phone recording stored as landscape + 90° rotation is reported as displayed (portrait)', async () => {
    const fx = video(7, 64 * 1024, { track: { width: 1920, height: 1080, fps: 29.97, rotation: 90 } });
    const d = await draftWith([fx]);
    const ev = await directUpload(app.getHttpServer(), bearer(citizen).authorization, d.id, d.evidence[0]!.id, fx.bytes);
    expect(ev).toMatchObject({ width: 1080, height: 1920 });
    expect(Number(ev.fps)).toBeCloseTo(29.97, 2);
  });

  it('video without a video track keeps width/height/fps null (no guessing)', async () => {
    const fx = video(5);
    const d = await draftWith([fx]);
    const ev = await directUpload(app.getHttpServer(), bearer(citizen).authorization, d.id, d.evidence[0]!.id, fx.bytes);
    expect(ev).toMatchObject({ width: null, height: null, fps: null, durationSeconds: 5 });
  });

  it('photo: the displayed size is recorded after processing, honouring EXIF orientation', async () => {
    const landscapeStoredAsPortrait = fixture(await realJpeg({ width: 800, height: 600, orientation: 6 }), 'image/jpeg');
    const d = await draftWith([landscapeStoredAsPortrait]);
    const pending = await directUpload(app.getHttpServer(), bearer(citizen).authorization, d.id, d.evidence[0]!.id, landscapeStoredAsPortrait.bytes);
    expect(pending).toMatchObject({ width: null, height: null, processingStatus: 'processing' }); // not measured yet at verification time
    await app.get(ThumbnailService).idle();
    const ev = (await http().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[0]!.id}`).set(bearer(citizen)).expect(200)).body.data;
    expect(ev).toMatchObject({ width: 600, height: 800, processingStatus: 'ready' }); // orientation 6 = rotated 90°
  });

  it('the original is untouched by processing (hash unchanged) and the stored EXIF orientation is still there', async () => {
    const fx = fixture(await realJpeg({ width: 640, height: 480, orientation: 6 }), 'image/jpeg');
    const d = await draftWith([fx]);
    await directUpload(app.getHttpServer(), bearer(citizen).authorization, d.id, d.evidence[0]!.id, fx.bytes);
    await app.get(ThumbnailService).idle();
    const key = (await withDb((c) => c.query('SELECT storage_key FROM evidence WHERE id = $1', [d.evidence[0]!.id]))).rows[0].storage_key;
    const storage = (await import('../src/modules/evidence/evidence-storage.service.js')).EvidenceStorageService;
    expect(await app.get(storage).sha256Of(key)).toBe(fx.meta.sha256);
  });
});

describe('evidence read APIs and deterministic ordering', () => {
  it('lists and gets evidence for the reporter; the order is the order of creation, every time', async () => {
    const items = [photo(), photo(), video(4), photo(), video(6)];
    const d = await draftWith(items);
    expect(d.evidence.map((e) => e.sha256)).toEqual(items.map((i) => i.meta.sha256));
    for (let i = 0; i < 6; i++) {
      const list = (await http().get(`/api/v1/reports/${d.id}/evidence`).set(bearer(citizen)).expect(200)).body.data;
      expect(list.map((e: { sha256: string }) => e.sha256)).toEqual(items.map((x) => x.meta.sha256));
    }
    const one = (await http().get(`/api/v1/reports/${d.id}/evidence/${d.evidence[2]!.id}`).set(bearer(citizen)).expect(200)).body.data;
    expect(one).toMatchObject({ id: d.evidence[2]!.id, kind: 'video', status: 'pending_upload' });
  });

  it('download file names follow that order (…-1, …-2, …) and so stay stable', async () => {
    const items = [photo(), photo(), photo()];
    const d = await draftWith(items);
    for (let i = 0; i < 3; i++) await directUpload(app.getHttpServer(), bearer(citizen).authorization, d.id, d.evidence[i]!.id, items[i]!.bytes);
    await http().post(`/api/v1/reports/${d.id}/submit`).set(bearer(citizen)).expect(200);
    const names: string[] = [];
    for (const ev of d.evidence) {
      const dl = (await http().get(`/api/v1/reports/${d.id}/evidence/${ev.id}/download-url`).set(bearer(citizen)).expect(200)).body.data;
      names.push(/filename="([^"]+)"/.exec(decodeURIComponent(new URL(dl.url).searchParams.get('response-content-disposition') ?? ''))![1]!);
    }
    expect(names.map((n) => n.replace(/^TG-\d{4}-\d{6}-/, ''))).toEqual(['1.jpg', '2.jpg', '3.jpg']);
  });

  it('visibility matches the report: other citizens 404; reviewers see submitted reports but never drafts', async () => {
    const d = await draftWith([photo()]);
    await http().get(`/api/v1/reports/${d.id}/evidence`).set(bearer(other)).expect(404);
    await http().get(`/api/v1/reports/${d.id}/evidence`).set(bearer(reviewer)).expect(404);
    const fx = photo();
    const s = await draftWith([fx]);
    await directUpload(app.getHttpServer(), bearer(citizen).authorization, s.id, s.evidence[0]!.id, fx.bytes);
    await http().post(`/api/v1/reports/${s.id}/submit`).set(bearer(citizen)).expect(200);
    const asReviewer = (await http().get(`/api/v1/reports/${s.id}/evidence`).set(bearer(reviewer)).expect(200)).body.data;
    expect(asReviewer[0]).toMatchObject({ status: 'uploaded', verified: true, uploadPath: null, uploadsPath: null });
  });
});

describe('durability of derived-preview processing', () => {
  it('re-queues a job that was interrupted (process restart) and leaves fresh and finished ones alone', async () => {
    const mk = async () => {
      const fx = fixture(await realJpeg({ width: 400, height: 300 }), 'image/jpeg');
      const d = await draftWith([fx]);
      await directUpload(app.getHttpServer(), bearer(citizen).authorization, d.id, d.evidence[0]!.id, fx.bytes);
      await app.get(ThumbnailService).idle();
      return d.evidence[0]!.id;
    };
    const [interrupted, fresh] = [await mk(), await mk()];
    // simulate "the API died while processing, 10 minutes ago" for one, and "still within its grace period" for the other
    await withDb(async (c) => {
      await c.query(`UPDATE evidence SET processing_status = 'PROCESSING', uploaded_at = now() - interval '10 minutes' WHERE id = $1`, [interrupted]);
      await c.query(`UPDATE evidence SET processing_status = 'PROCESSING', uploaded_at = now() WHERE id = $1`, [fresh]);
      await c.query(`DELETE FROM evidence_derivatives WHERE evidence_id = $1`, [interrupted]); // verify the sweep really rebuilds it
    });
    const queued = await app.get(ThumbnailService).sweep();
    expect(queued).toBeGreaterThanOrEqual(1);
    await app.get(ThumbnailService).idle();
    const rows = (await withDb((c) => c.query(`SELECT id::text, processing_status::text AS s, (SELECT count(*)::int FROM evidence_derivatives d WHERE d.evidence_id = e.id) AS thumbs FROM evidence e WHERE id = ANY($1::uuid[])`, [[interrupted, fresh]]))).rows;
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[interrupted]).toMatchObject({ s: 'READY', thumbs: 1 }); // recovered
    expect(by[fresh]).toMatchObject({ s: 'PROCESSING' }); // within the grace period: not touched
  });
});

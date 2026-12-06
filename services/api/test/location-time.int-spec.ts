/**
 * GPS, time and PostGIS (docs/location/gps-and-time.md). Everything the device reports is stored as REPORTED: the platform
 * never marks coordinates or device clocks as verified. Spatial behaviour is tested against the real PostGIS database.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { formatWithOffset } from '../src/modules/common/time.js';
import { createTestApp, fixture, photo, realJpeg, validReport, withDb, directUpload } from './helpers.js';
import { accessToken, newIdentity } from './token-factory.js';

let app: INestApplication<App>;
const citizen = newIdentity(['CITIZEN']);
let auth: Record<string, string>;
const http = () => request(app.getHttpServer());
const create = (overrides: Record<string, unknown> = {}, evidence = [photo()]) =>
  http().post('/api/v1/reports').set({ ...auth, 'idempotency-key': randomUUID() }).send(validReport(overrides, evidence));
const minutesAgoWith = (m: number, offset: number | null) => formatWithOffset(new Date(Date.now() - m * 60_000), offset);

beforeAll(async () => {
  app = await createTestApp();
  auth = { authorization: `Bearer ${await accessToken(citizen)}` };
  await http().get('/api/v1/me').set(auth).expect(200);
});
afterAll(async () => {
  await app?.close();
});

describe('time: incident, device capture and server receipt are separate, UTC-stored, offset-preserving', () => {
  it.each([
    ['+03:00', 180],
    ['-05:30', -330],
    ['+05:45', 345],
    ['Z', 0],
  ])('keeps the instant in UTC and the client offset %s', async (_label, offset) => {
    const sent = minutesAgoWith(45, offset);
    const res = await create({ incidentAt: sent }).expect(201);
    expect(res.body.data.incidentUtcOffsetMinutes).toBe(offset);
    expect(new Date(res.body.data.incidentAt).getTime()).toBe(new Date(sent).getTime()); // same instant
    expect(res.body.data.incidentAt).toMatch(/Z$/); // always UTC on the wire
    const row = (await withDb((c) => c.query(`SELECT incident_at, incident_utc_offset_min, pg_typeof(incident_at)::text AS type FROM reports WHERE id = $1`, [res.body.data.id]))).rows[0];
    expect(row.type).toBe('timestamp with time zone');
    expect(row.incident_utc_offset_min).toBe(offset);
  });

  it('a timestamp WITHOUT an offset is treated as UTC (never as the server time zone) and its offset is recorded as unknown', async () => {
    const naive = new Date(Date.now() - 50 * 60_000).toISOString().slice(0, 19); // no Z, no offset
    const res = await create({ incidentAt: naive }).expect(201);
    expect(res.body.data.incidentUtcOffsetMinutes).toBeNull();
    expect(res.body.data.incidentAt).toBe(`${naive}.000Z`);
  });

  it.each([['2026-13-45T10:00:00Z'], ['yesterday'], ['2026-12-01T10:00:00+15:00'], ['']])('rejects the impossible incident time "%s"', async (bad) => {
    const res = await create({ incidentAt: bad });
    expect(res.status).toBe(400);
  });

  it('rejects incident times in the future and older than 90 days', async () => {
    expect((await create({ incidentAt: new Date(Date.now() + 3600_000).toISOString() })).status).toBe(400);
    expect((await create({ incidentAt: new Date(Date.now() - 91 * 86_400_000).toISOString() })).status).toBe(400);
  });

  it('keeps four different moments apart: incident (citizen), device capture (device clock), server receipt of the draft and of the verified file', async () => {
    const skewed = fixture((await realJpeg({ width: 320, height: 240 })), 'image/jpeg', { capturedAt: minutesAgoWith(180, 120) }); // device clock 3 h behind, +02:00
    const draft = (await create({ incidentAt: minutesAgoWith(20, 180) }, [skewed]).expect(201)).body.data;
    await directUpload(app.getHttpServer(), auth.authorization!, draft.id, draft.evidence[0].id, skewed.bytes);
    const d = (await http().get(`/api/v1/reports/${draft.id}`).set(auth).expect(200)).body.data;
    const ev = d.evidence[0];

    expect(ev.capturedAt).toBe(new Date(skewed.meta.capturedAt).toISOString()); // stored exactly as reported – NOT "corrected"
    expect(ev.capturedUtcOffsetMinutes).toBe(120);
    expect(d.incidentUtcOffsetMinutes).toBe(180);
    const now = Date.now();
    expect(Math.abs(new Date(d.createdAt).getTime() - now)).toBeLessThan(30_000); // server receipt (draft)
    expect(Math.abs(new Date(ev.uploadedAt).getTime() - now)).toBeLessThan(30_000); // server receipt (verified file)
    // a device clock that is hours off shows up as a visible gap between device time and server time – nothing silently trusted:
    expect(new Date(d.createdAt).getTime() - new Date(ev.capturedAt).getTime()).toBeGreaterThan(2.5 * 3600_000);
    const submitted = (await http().post(`/api/v1/reports/${draft.id}/submit`).set(auth).expect(200)).body.data;
    expect(new Date(submitted.submittedAt).getTime()).toBeGreaterThanOrEqual(new Date(ev.uploadedAt).getTime());
  });
});

describe('GPS: coordinates, accuracy, provenance', () => {
  it('stores and returns what the device reported, including provenance fields', async () => {
    const fix = new Date(Date.now() - 90_000).toISOString();
    const res = await create({ location: { latitude: 41.008237, longitude: 28.978359, accuracyM: 6.25, source: 'device_gps', capturedAt: fix, mockProvider: false } }).expect(201);
    expect(res.body.data.location).toMatchObject({ latitude: 41.008237, longitude: 28.978359, accuracyM: 6.25, source: 'device_gps', capturedAt: fix, mockProvider: false });
  });

  it('flags a mock-location provider for reviewers and keeps manual entries distinguishable; omitted provenance is "unknown"', async () => {
    const mocked = (await create({ location: { latitude: 41, longitude: 29, source: 'device_gps', mockProvider: true } }).expect(201)).body.data.location;
    expect(mocked).toMatchObject({ source: 'device_gps', mockProvider: true });
    const manual = (await create({ location: { latitude: 41, longitude: 29, source: 'manual' } }).expect(201)).body.data.location;
    expect(manual).toMatchObject({ source: 'manual', capturedAt: null, mockProvider: null });
    const plain = (await create({ location: { latitude: 41, longitude: 29 } }).expect(201)).body.data.location;
    expect(plain).toMatchObject({ source: 'unknown', capturedAt: null, mockProvider: null, accuracyM: null });
  });

  it('there is no field that claims verification', async () => {
    const loc = (await create().expect(201)).body.data.location;
    expect(Object.keys(loc).filter((k) => /verif|trust|valid/i.test(k))).toEqual([]);
  });

  it.each([
    ['latitude above 90', { latitude: 90.0001, longitude: 29 }],
    ['latitude below -90', { latitude: -91, longitude: 29 }],
    ['longitude above 180', { latitude: 41, longitude: 180.5 }],
    ['longitude below -180', { latitude: 41, longitude: -181 }],
    ['latitude as text', { latitude: 'north', longitude: 29 }],
    ['latitude null', { latitude: null, longitude: 29 }],
    ['longitude missing', { latitude: 41 }],
    ['negative accuracy', { latitude: 41, longitude: 29, accuracyM: -1 }],
    ['absurd accuracy', { latitude: 41, longitude: 29, accuracyM: 100001 }],
    ['unknown source', { latitude: 41, longitude: 29, source: 'satellite-verified' }],
    ['non-boolean mock flag', { latitude: 41, longitude: 29, mockProvider: 'no' }],
    ['GPS fix in the future', { latitude: 41, longitude: 29, capturedAt: new Date(Date.now() + 3600_000).toISOString() }],
    ['GPS fix not a date', { latitude: 41, longitude: 29, capturedAt: 'yesterday' }],
  ])('rejects %s', async (_n, location) => {
    const res = await create({ location });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('accepts the extreme valid coordinates', async () => {
    for (const [latitude, longitude] of [[90, 180], [-90, -180], [0, 0]]) await create({ location: { latitude, longitude } }).expect(201);
  });

  it('a report without a location is refused (missing GPS permission cannot silently produce an unlocated report)', async () => {
    const body = validReport();
    delete body.location;
    const res = await http().post('/api/v1/reports').set({ ...auth, 'idempotency-key': randomUUID() }).send(body);
    expect(res.status).toBe(400);
  });

  it('a draft can be corrected with a new location (replacement semantics, provenance replaced too)', async () => {
    const d = (await create({ location: { latitude: 41, longitude: 29, source: 'device_gps', mockProvider: true } }).expect(201)).body.data;
    const upd = await http().patch(`/api/v1/reports/${d.id}`).set(auth).send({ version: d.version, location: { latitude: 39.9, longitude: 32.8, source: 'manual' } }).expect(200);
    expect(upd.body.data.location).toMatchObject({ latitude: 39.9, longitude: 32.8, source: 'manual', mockProvider: null });
  });
});

describe('PostGIS (real database)', () => {
  let istanbul: string;
  let ankara: string;
  beforeAll(async () => {
    istanbul = (await create({ location: { latitude: 41.0082, longitude: 28.9784 } }).expect(201)).body.data.id;
    ankara = (await create({ location: { latitude: 39.9334, longitude: 32.8597 } }).expect(201)).body.data.id;
  });
  const pointOf = (reportId: string) => `(SELECT l.point FROM locations l JOIN reports r ON r.location_id = l.id WHERE r.id = '${reportId}')`;

  it('stores geography(Point, 4326) in (longitude, latitude) order', async () => {
    const r = (await withDb((c) => c.query(`SELECT ST_X(point::geometry) AS lon, ST_Y(point::geometry) AS lat, ST_SRID(point::geometry) AS srid, GeometryType(point::geometry) AS t FROM locations l JOIN reports r ON r.location_id = l.id WHERE r.id = $1`, [istanbul]))).rows[0];
    expect(r).toEqual({ lon: 28.9784, lat: 41.0082, srid: 4326, t: 'POINT' });
  });

  it('computes real-world distances on the spheroid (Istanbul–Ankara ≈ 350 km)', async () => {
    const km = (await withDb((c) => c.query(`SELECT ST_Distance(${pointOf(istanbul)}, ${pointOf(ankara)}) / 1000 AS km`))).rows[0].km;
    expect(Number(km)).toBeGreaterThan(345);
    expect(Number(km)).toBeLessThan(355);
  });

  it('finds reports within a radius (ST_DWithin) and excludes distant ones', async () => {
    const near = await withDb((c) => c.query(`SELECT r.id::text FROM reports r JOIN locations l ON l.id = r.location_id WHERE ST_DWithin(l.point, ST_SetSRID(ST_MakePoint(28.9790, 41.0085), 4326)::geography, 500) AND r.id = ANY($1::uuid[])`, [[istanbul, ankara]]));
    expect(near.rows.map((r) => r.id)).toEqual([istanbul]);
    const wide = await withDb((c) => c.query(`SELECT r.id::text FROM reports r JOIN locations l ON l.id = r.location_id WHERE ST_DWithin(l.point, ST_SetSRID(ST_MakePoint(28.9790, 41.0085), 4326)::geography, 400000) AND r.id = ANY($1::uuid[])`, [[istanbul, ankara]]));
    expect(wide.rows.map((r) => r.id).sort()).toEqual([istanbul, ankara].sort());
  });

  it('uses the GiST spatial index for radius queries', async () => {
    const plan = await withDb(async (c) => {
      await c.query('BEGIN');
      await c.query('SET LOCAL enable_seqscan = off'); // tiny test table: force the planner to show what it CAN use
      const rows = (await c.query(`EXPLAIN SELECT id FROM locations WHERE ST_DWithin(point, ST_SetSRID(ST_MakePoint(28.97, 41.0), 4326)::geography, 1000)`)).rows;
      await c.query('ROLLBACK');
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).toMatch(/locations_point_idx/);
  });

  it('the application can build the same query as its runtime role (privileges for PostGIS functions and tables)', async () => {
    const url = process.env.TEST_APP_DATABASE_URL!;
    const { default: pg } = await import('pg');
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      const r = await c.query(`SELECT count(*)::int AS n FROM locations WHERE ST_DWithin(point, tg_point(28.9784, 41.0082), 5000)`);
      expect(r.rows[0].n).toBeGreaterThan(0);
    } finally {
      await c.end();
    }
  });
});

/**
 * Phase 6 (TG-0029): permission / accuracy / fix kind, manual location with a device fix, device time zone, X-Client-Time clock skew,
 * time warnings, and the PostGIS proximity method. Field dictionary: docs/location/gps-and-time.md section 6.
 * Everything runs against the real PostGIS test database and the production HTTP pipeline.
 *
 * HANDOFF: written by backend-core but services/api/test/** is owned by qa (ownership.json). Move this file to
 * services/api/test/phase6-gps-time.int-spec.ts and change the three './' import prefixes to './' and '../src/' to '../src/'.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { LocationsRepository, nearbyQuery, MAX_NEARBY_RADIUS_M } from '../src/modules/locations/locations.repository.js';
import { formatWithOffset } from '../src/modules/common/time.js';
import { createTestApp, minutesAgo, photo, validReport, withDb, type EvidenceFixture } from './helpers.js';
import { accessToken, newIdentity } from './token-factory.js';

let app: INestApplication<App>;
const citizen = newIdentity(['CITIZEN']);
let auth: Record<string, string>;
const http = () => request(app.getHttpServer());

const baseLocation = { latitude: 41.0082, longitude: 28.9784, accuracyM: 8.5 };
const create = (overrides: Record<string, unknown> = {}, headers: Record<string, string> = {}, key: string = randomUUID(), evidence: EvidenceFixture[] = [photo()]) =>
  http().post('/api/v1/reports').set({ ...auth, 'idempotency-key': key, ...headers }).send(validReport(overrides, evidence));
const withLocation = (extra: Record<string, unknown>) => ({ location: { ...baseLocation, ...extra } });
const dbRow = async (reportId: string) =>
  (await withDb((c) => c.query(`SELECT r.device_timezone, r.clock_skew_sec, l.* FROM reports r JOIN locations l ON l.id = r.location_id WHERE r.id = $1`, [reportId]))).rows[0];
const minutesAgoWith = (m: number, offset: number): string => formatWithOffset(new Date(Date.now() - m * 60_000), offset);

beforeAll(async () => {
  app = await createTestApp();
  auth = { authorization: `Bearer ${await accessToken(citizen)}` };
  await http().get('/api/v1/me').set(auth).expect(200);
});
afterAll(async () => {
  await app?.close();
});

describe('migration 20261206100000_phase6_gps_time: additive, nullable, CHECK-guarded', () => {
  it('adds only nullable columns without defaults, so old rows and old clients keep working', async () => {
    const cols = await withDb((c) =>
      c.query(
        `SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns
         WHERE (table_name, column_name) IN (('locations','permission_status'),('locations','permission_accuracy'),('locations','fix_kind'),('locations','device_fix_distance_m'),
           ('reports','device_timezone'),('reports','clock_skew_sec'),
           ('evidence','metadata_captured_at'),('evidence','metadata_captured_utc_offset_min'),('evidence','metadata_time_source'))`,
      ),
    );
    expect(cols.rows).toHaveLength(9);
    for (const r of cols.rows) expect([r.column_name, r.is_nullable, r.column_default]).toEqual([r.column_name, 'YES', null]);
  });

  it('does not add any enum type (VARCHAR + CHECK only: ALTER TYPE ADD VALUE cannot be rolled back)', async () => {
    const types = await withDb((c) => c.query(`SELECT typname FROM pg_type WHERE typname IN ('permission_status','permission_accuracy','fix_kind')`));
    expect(types.rows).toHaveLength(0);
  });

  it.each([
    ['permission_status outside the list', `permission_status = 'maybe'`],
    ['permission_accuracy outside the list', `permission_accuracy = 'exact'`],
    ['fix_kind outside the list', `fix_kind = 'stale', source = 'DEVICE_GPS'`],
    ['negative distance', `device_fix_distance_m = -1, source = 'MANUAL'`],
    ['distance beyond half the Earth circumference', `device_fix_distance_m = 20040001, source = 'MANUAL'`],
    ['accuracy authorisation without a granted permission', `permission_accuracy = 'precise', permission_status = 'denied'`],
    ['device_gps with a denied permission', `source = 'DEVICE_GPS', permission_status = 'denied'`],
    ['fix kind on a manual point', `fix_kind = 'fresh', source = 'MANUAL'`],
    ['device-fix distance on a device_gps point', `device_fix_distance_m = 10, source = 'DEVICE_GPS'`],
  ])('the database itself rejects: %s', async (_name, assignment) => {
    const id = (await withDb((c) => c.query(`INSERT INTO locations (point) VALUES (tg_point(29, 41)) RETURNING id::text`))).rows[0].id as string;
    await expect(withDb((c) => c.query(`UPDATE locations SET ${assignment} WHERE id = $1::uuid`, [id]))).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects an out-of-range clock skew, a malformed time zone, an impossible metadata offset and an unknown metadata time source', async () => {
    const draft = (await create().expect(201)).body.data;
    await expect(withDb((c) => c.query(`UPDATE reports SET clock_skew_sec = 315360001 WHERE id = $1::uuid`, [draft.id]))).rejects.toMatchObject({ code: '23514' });
    await expect(withDb((c) => c.query(`UPDATE reports SET device_timezone = 'not a zone!' WHERE id = $1::uuid`, [draft.id]))).rejects.toMatchObject({ code: '23514' });
    await expect(withDb((c) => c.query(`UPDATE evidence SET metadata_captured_utc_offset_min = 841 WHERE id = $1::uuid`, [draft.evidence[0].id]))).rejects.toMatchObject({ code: '23514' });
    await expect(withDb((c) => c.query(`UPDATE evidence SET metadata_time_source = 'gps' WHERE id = $1::uuid`, [draft.evidence[0].id]))).rejects.toMatchObject({ code: '23514' });
    // the evidence fingerprint trigger does not get in the way of the new columns (TG-0031 will fill them)
    await withDb((c) => c.query(`UPDATE evidence SET metadata_time_source = 'none' WHERE id = $1::uuid`, [draft.evidence[0].id]));
  });
});

describe('location: permission, accuracy authorisation, fix kind', () => {
  it('stores and returns the permission claims of a fresh device fix', async () => {
    const res = await create(withLocation({ source: 'device_gps', permissionStatus: 'granted', permissionAccuracy: 'precise', fixKind: 'fresh' })).expect(201);
    expect(res.body.data.location).toMatchObject({ source: 'device_gps', permissionStatus: 'granted', permissionAccuracy: 'precise', fixKind: 'fresh', deviceFixDistanceM: null });
    const row = await dbRow(res.body.data.id);
    expect([row.permission_status, row.permission_accuracy, row.fix_kind]).toEqual(['granted', 'precise', 'fresh']);
  });

  it('a last-known fix and an approximate authorisation are kept as claimed', async () => {
    const res = await create(withLocation({ source: 'device_gps', permissionStatus: 'granted', permissionAccuracy: 'approximate', fixKind: 'last_known' })).expect(201);
    expect(res.body.data.location).toMatchObject({ permissionAccuracy: 'approximate', fixKind: 'last_known' });
  });

  it('old clients (none of the new fields) still work and read back null, never invented values', async () => {
    const res = await create({ location: baseLocation }).expect(201);
    expect(res.body.data.location).toMatchObject({ permissionStatus: null, permissionAccuracy: null, fixKind: null, deviceFixDistanceM: null });
    expect(res.body.data).toMatchObject({ deviceTimezone: null, clockSkewSec: null, timeWarnings: [] });
  });

  it('a denied permission with a manual point is accepted (the citizen picked a place on the map)', async () => {
    const res = await create(withLocation({ source: 'manual', permissionStatus: 'denied', permissionAccuracy: 'unknown' })).expect(201);
    expect(res.body.data.location).toMatchObject({ source: 'manual', permissionStatus: 'denied', permissionAccuracy: 'unknown', deviceFixDistanceM: null });
  });

  it.each([
    ['device_gps with a denied permission', { source: 'device_gps', permissionStatus: 'denied' }, 'location.permissionStatus'],
    ['device_gps with an undetermined permission', { source: 'device_gps', permissionStatus: 'undetermined' }, 'location.permissionStatus'],
    ['precise accuracy without a granted permission', { source: 'manual', permissionStatus: 'denied', permissionAccuracy: 'precise' }, 'location.permissionAccuracy'],
    ['precise accuracy without any permission status', { source: 'manual', permissionAccuracy: 'precise' }, 'location.permissionAccuracy'],
    ['fixKind on a manual point', { source: 'manual', fixKind: 'fresh' }, 'location.fixKind'],
    ['fixKind without a source', { fixKind: 'fresh' }, 'location.fixKind'],
    ['deviceFix on a device_gps point', { source: 'device_gps', deviceFix: { latitude: 41, longitude: 29 } }, 'location.deviceFix'],
    ['deviceFix without a source', { deviceFix: { latitude: 41, longitude: 29 } }, 'location.deviceFix'],
  ])('rejects %s with 400 VALIDATION_FAILED naming the field', async (_n, extra, field) => {
    const res = await create(withLocation(extra));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details.map((d: { field: string }) => d.field)).toContain(field);
  });

  it.each([
    ['unknown permissionStatus', { permissionStatus: 'always' }],
    ['unknown permissionAccuracy', { permissionAccuracy: 'full' }],
    ['unknown fixKind', { source: 'device_gps', fixKind: 'cached' }],
    ['deviceFix latitude above 90', { source: 'manual', deviceFix: { latitude: 91, longitude: 29 } }],
    ['deviceFix longitude below -180', { source: 'manual', deviceFix: { latitude: 41, longitude: -181 } }],
    ['deviceFix with text coordinates', { source: 'manual', deviceFix: { latitude: 'north', longitude: 29 } }],
    ['deviceFix with a missing longitude', { source: 'manual', deviceFix: { latitude: 41 } }],
    ['deviceFix that is not an object', { source: 'manual', deviceFix: '41,29' }],
    ['deviceFix with an extra property (altitude is not collected)', { source: 'manual', deviceFix: { latitude: 41, longitude: 29, altitude: 12 } }],
  ])('rejects %s with 400 VALIDATION_FAILED', async (_n, extra) => {
    const res = await create(withLocation(extra));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it.each([
    ['latitude 90.0001', { latitude: 90.0001, longitude: 29 }],
    ['longitude -180.5', { latitude: 41, longitude: -180.5 }],
    ['latitude "NaN" (JSON cannot carry NaN)', { latitude: 'NaN', longitude: 29 }],
    ['longitude "Infinity"', { latitude: 41, longitude: 'Infinity' }],
  ])('invalid coordinate (%s) -> 400 VALIDATION_FAILED and the value is not echoed back', async (_n, location) => {
    const res = await create({ location });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(res.body)).not.toMatch(/90\.0001|-180\.5/);
  });
});

describe('manual location: the device point only produces a distance and is never stored', () => {
  // 0.0002 degrees of latitude is about 22 m on the spheroid.
  const manual = { latitude: 41.0, longitude: 29.0 };
  const device = { latitude: 41.0002, longitude: 29.0 };

  it('computes deviceFixDistanceM on the server (metres, rounded) and does not return the device point', async () => {
    const res = await create(withLocation({ ...manual, source: 'manual', permissionStatus: 'granted', permissionAccuracy: 'approximate', deviceFix: device })).expect(201);
    const loc = res.body.data.location;
    expect(loc.deviceFixDistanceM).toBeGreaterThanOrEqual(21);
    expect(loc.deviceFixDistanceM).toBeLessThanOrEqual(23);
    expect(loc).not.toHaveProperty('deviceFix');
    expect(JSON.stringify(res.body)).not.toMatch(/41\.0002/);
    expect(loc.latitude).toBeCloseTo(41.0, 6); // the response carries the MANUAL point
  });

  it('matches PostGIS ST_Distance (geography, spheroid) for a long distance too', async () => {
    const far = { latitude: 39.9334, longitude: 32.8597 }; // Ankara
    const res = await create(withLocation({ latitude: 41.0082, longitude: 28.9784, source: 'manual', deviceFix: far })).expect(201);
    const expected = (await withDb((c) => c.query(`SELECT ROUND(ST_Distance(tg_point(28.9784, 41.0082), tg_point(32.8597, 39.9334)))::int AS d`))).rows[0].d;
    expect(res.body.data.location.deviceFixDistanceM).toBe(expected);
    expect(expected).toBeGreaterThan(340_000);
    expect(expected).toBeLessThan(360_000);
  });

  it('the device point is nowhere in the database: the stored point is the manual one and no column holds the device coordinates', async () => {
    const res = await create(withLocation({ ...manual, source: 'manual', deviceFix: { latitude: 41.0003, longitude: 29.0003 } })).expect(201);
    const row = await dbRow(res.body.data.id);
    const stored = JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(row.device_fix_distance_m).toBeGreaterThan(0);
    expect(stored).not.toMatch(/41\.0003|29\.0003/);
    const pointText = (await withDb((c) => c.query(`SELECT ST_AsText(point::geometry) AS t FROM locations WHERE id = $1`, [row.id]))).rows[0].t as string;
    expect(pointText).toBe('POINT(29 41)'); // the manual point, not the device point
    // the whole row of the location table as text must not contain the device coordinates anywhere
    const asText = (await withDb((c) => c.query(`SELECT l::text AS t, ST_AsText(l.point::geometry) AS p FROM locations l WHERE l.id = $1`, [row.id]))).rows[0];
    expect(`${asText.t} ${asText.p}`).not.toMatch(/41\.0003|29\.0003/);
    const cols = (await withDb((c) => c.query(`SELECT column_name FROM information_schema.columns WHERE table_name IN ('locations','reports') AND column_name ILIKE '%device_fix%'`))).rows.map((r) => r.column_name);
    expect(cols).toEqual(['device_fix_distance_m']);
  });

  it('a manual point without a device fix has no distance (nothing is guessed)', async () => {
    const res = await create(withLocation({ ...manual, source: 'manual' })).expect(201);
    expect(res.body.data.location.deviceFixDistanceM).toBeNull();
  });

  it('PATCH recomputes the distance from the new device fix and clears it when the update carries none', async () => {
    const draft = (await create(withLocation({ ...manual, source: 'manual', deviceFix: device })).expect(201)).body.data;
    const first = draft.location.deviceFixDistanceM as number;
    const patched = (
      await http().patch(`/api/v1/reports/${draft.id}`).set(auth).send({ version: draft.version, location: { ...manual, source: 'manual', deviceFix: { latitude: 41.001, longitude: 29.0 } } }).expect(200)
    ).body.data;
    expect(patched.location.deviceFixDistanceM).toBeGreaterThan(first * 4); // about 111 m
    const cleared = (await http().patch(`/api/v1/reports/${draft.id}`).set(auth).send({ version: patched.version, location: { ...manual, source: 'manual' } }).expect(200)).body.data;
    expect(cleared.location.deviceFixDistanceM).toBeNull();
    expect((await dbRow(draft.id)).device_fix_distance_m).toBeNull();
  });

  it('PATCH applies the same cross-field rules', async () => {
    const draft = (await create(withLocation({ source: 'device_gps' })).expect(201)).body.data;
    const res = await http().patch(`/api/v1/reports/${draft.id}`).set(auth).send({ version: draft.version, location: { ...baseLocation, source: 'device_gps', deviceFix: device } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});

describe('X-Client-Time -> clockSkewSec (measured once, at draft creation)', () => {
  const clientNow = (offsetMs = 0, offsetMinutes = 180) => formatWithOffset(new Date(Date.now() + offsetMs), offsetMinutes);

  it('a device clock 2 hours ahead gives clockSkewSec close to 7200 and a clock_skew warning', async () => {
    const res = await create({}, { 'x-client-time': clientNow(2 * 3600_000) }).expect(201);
    expect(res.body.data.clockSkewSec).toBeGreaterThan(7190);
    expect(res.body.data.clockSkewSec).toBeLessThan(7210);
    expect(res.body.data.timeWarnings).toContain('clock_skew');
    expect((await dbRow(res.body.data.id)).clock_skew_sec).toBe(res.body.data.clockSkewSec);
  });

  it('a device clock behind gives a negative value; a correct clock stays within a few seconds and raises no warning', async () => {
    const behind = (await create({}, { 'x-client-time': clientNow(-3600_000) }).expect(201)).body.data;
    expect(behind.clockSkewSec).toBeLessThan(-3590);
    expect(behind.timeWarnings).toContain('clock_skew');
    const ok = (await create({}, { 'x-client-time': clientNow(0) }).expect(201)).body.data;
    expect(Math.abs(ok.clockSkewSec)).toBeLessThan(10);
    expect(ok.timeWarnings).not.toContain('clock_skew');
  });

  it('a draft prepared OFFLINE long ago and sent now is not flagged: the header is the clock at SEND time, not the incident time', async () => {
    const res = await create({ incidentAt: minutesAgo(60 * 24 * 3) }, { 'x-client-time': clientNow(0) }).expect(201);
    expect(Math.abs(res.body.data.clockSkewSec)).toBeLessThan(10);
    expect(res.body.data.timeWarnings).not.toContain('clock_skew');
  });

  it('accepts Z and fractional seconds', async () => {
    const res = await create({}, { 'x-client-time': new Date().toISOString() }).expect(201);
    expect(Math.abs(res.body.data.clockSkewSec)).toBeLessThan(10);
  });

  it('without the header clockSkewSec is null (old clients)', async () => {
    expect((await create().expect(201)).body.data.clockSkewSec).toBeNull();
  });

  it.each([
    ['no offset', '2026-12-06T10:15:00'],
    ['not a date', 'yesterday'],
    ['offset without colon', '2026-12-06T10:15:00+0300'],
    ['impossible date', '2026-02-31T10:15:00Z'],
    ['absurd offset', '2026-12-06T10:15:00+15:00'],
    ['too long', `2026-12-06T10:15:00Z${'0'.repeat(30)}`],
  ])('a malformed X-Client-Time (%s) is 400 VALIDATION_FAILED naming the header', async (_n, value) => {
    const res = await create({}, { 'x-client-time': value });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details[0].field).toBe('X-Client-Time');
  });

  it('IDEMPOTENT REPLAY does not change the first measurement, whatever the replay header says (and is not a conflict)', async () => {
    const key = randomUUID();
    const ev = [photo()];
    const send = (headers: Record<string, string>) => create({}, headers, key, ev);
    const first = await send({ 'x-client-time': clientNow(2 * 3600_000) });
    expect(first.status).toBe(201);
    const skew = first.body.data.clockSkewSec as number;
    const replay = await send({ 'x-client-time': clientNow(0) });
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.data.clockSkewSec).toBe(skew);
    const noHeader = await send({});
    expect(noHeader.status).toBe(200);
    expect(noHeader.body.data.clockSkewSec).toBe(skew);
    expect((await dbRow(first.body.data.id)).clock_skew_sec).toBe(skew);
  });

  it('PATCH never changes it either', async () => {
    const draft = (await create({}, { 'x-client-time': clientNow(2 * 3600_000) }).expect(201)).body.data;
    const patched = (await http().patch(`/api/v1/reports/${draft.id}`).set({ ...auth, 'x-client-time': clientNow(0) }).send({ version: draft.version, description: 'güncellendi' }).expect(200)).body.data;
    expect(patched.clockSkewSec).toBe(draft.clockSkewSec);
  });

  it('is part of the detail response only: the list summary carries no skew, time zone or location metadata', async () => {
    const draft = (await create({}, { 'x-client-time': clientNow(2 * 3600_000) }).expect(201)).body.data;
    const list = (await http().get('/api/v1/reports?status=draft&pageSize=100').set(auth).expect(200)).body.data as Record<string, unknown>[];
    const summary = list.find((r) => r.id === draft.id)!;
    expect(summary).toBeDefined();
    for (const key of ['clockSkewSec', 'deviceTimezone', 'timeWarnings', 'location']) expect(summary).not.toHaveProperty(key);
  });
});

describe('deviceTimezone (IANA) and timezone_offset_mismatch', () => {
  it('stores the identifier as sent and returns it; the incident offset stays the primary record and is not recomputed', async () => {
    const res = await create({ deviceTimezone: 'Europe/Istanbul', incidentAt: minutesAgoWith(30, 180) }).expect(201);
    expect(res.body.data).toMatchObject({ deviceTimezone: 'Europe/Istanbul', incidentUtcOffsetMinutes: 180, timeWarnings: [] });
    expect((await dbRow(res.body.data.id)).device_timezone).toBe('Europe/Istanbul');
  });

  it('flags a zone/offset disagreement as a hint, without rejecting the report', async () => {
    const res = await create({ deviceTimezone: 'Europe/Istanbul', incidentAt: minutesAgoWith(30, 0) }).expect(201);
    expect(res.body.data.incidentUtcOffsetMinutes).toBe(0); // not "corrected" to 180
    expect(res.body.data.timeWarnings).toEqual(['timezone_offset_mismatch']);
  });

  it('an offset-less incident time (offset unknown) produces no mismatch warning', async () => {
    const naive = new Date(Date.now() - 50 * 60_000).toISOString().slice(0, 19);
    const res = await create({ deviceTimezone: 'Europe/Istanbul', incidentAt: naive }).expect(201);
    expect(res.body.data.incidentUtcOffsetMinutes).toBeNull();
    expect(res.body.data.timeWarnings).toEqual([]);
  });

  it('daylight saving: the offset in force at the incident time is what counts (Europe/Berlin, whatever it is today)', async () => {
    // Only incident times within 90 days are accepted, so the exact DST boundaries are covered in report-time.spec.ts; here the API path is checked.
    const now = new Date();
    const name = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Berlin', timeZoneName: 'longOffset' }).formatToParts(now).find((p) => p.type === 'timeZoneName')!.value;
    const offset = name === 'GMT' ? 0 : (name.startsWith('GMT-') ? -1 : 1) * (Number(name.slice(4, 6)) * 60 + Number(name.slice(7, 9)));
    const ok = await create({ deviceTimezone: 'Europe/Berlin', incidentAt: formatWithOffset(new Date(now.getTime() - 600_000), offset) }).expect(201);
    expect(ok.body.data.timeWarnings).toEqual([]);
    const wrong = await create({ deviceTimezone: 'Europe/Berlin', incidentAt: formatWithOffset(new Date(now.getTime() - 600_000), offset + 60) }).expect(201);
    expect(wrong.body.data.timeWarnings).toEqual(['timezone_offset_mismatch']);
  });

  it.each([
    ['unknown to the Intl data', 'Mars/Olympus_Mons'],
    ['wrong shape', 'Europe Istanbul'],
    ['starts with a digit', '3Europe/Istanbul'],
    ['offset notation instead of a zone', '+03:00'],
    ['too long', `Europe/${'A'.repeat(70)}`],
    ['empty', ''],
    ['not a string', 42],
  ])('rejects a deviceTimezone that is %s with 400 VALIDATION_FAILED', async (_n, value) => {
    const res = await create({ deviceTimezone: value });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('cannot be changed by PATCH (unknown property for the update DTO)', async () => {
    const draft = (await create({ deviceTimezone: 'Europe/Istanbul' }).expect(201)).body.data;
    const res = await http().patch(`/api/v1/reports/${draft.id}`).set(auth).send({ version: draft.version, deviceTimezone: 'UTC' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('is not part of the idempotency comparison: a retry with another zone replays the same report instead of conflicting', async () => {
    const key = randomUUID();
    const ev = [photo()];
    const first = await create({ deviceTimezone: 'Europe/Istanbul' }, {}, key, ev);
    expect(first.status).toBe(201);
    const second = await create({ deviceTimezone: 'UTC' }, {}, key, ev);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(second.body.data.deviceTimezone).toBe('Europe/Istanbul');
  });
});

describe('LocationsRepository.findNear (ST_DWithin, GiST index)', () => {
  // Latitude steps of 0.0001 degree are about 11.1 m. Centre point: (41.5, 29.5).
  const centre = { latitude: 41.5, longitude: 29.5 };
  const ids: Record<string, string> = {};
  let repo: LocationsRepository;

  beforeAll(async () => {
    repo = app.get(LocationsRepository, { strict: false });
    const make = async (name: string, dLat: number, dLon = 0) => {
      ids[name] = await repo.create({ latitude: centre.latitude + dLat, longitude: centre.longitude + dLon, city: 'phase6-nearby' });
    };
    await make('at10m', 0.00009); // about 10 m
    await make('at22m', 0.0002); // about 22 m
    await make('at44m', 0.0004); // about 44 m
    await make('at55mWest', 0, -0.00066); // about 55 m (longitude degrees shrink with cos(latitude))
    await make('at5km', 0.045); // about 5 km
  });
  afterAll(async () => {
    await withDb((c) => c.query(`DELETE FROM locations WHERE city IN ('phase6-nearby', 'phase6-bulk')`));
  });

  it('finds what is within 30 m and not what is outside, nearest first', async () => {
    const found = await repo.findNear(centre.latitude, centre.longitude, 30);
    expect(found.map((f) => f.id)).toEqual([ids.at10m, ids.at22m]);
    expect(found[0]!.distanceM).toBeGreaterThanOrEqual(9);
    expect(found[0]!.distanceM).toBeLessThanOrEqual(11);
    expect(found[1]!.distanceM).toBeGreaterThanOrEqual(21);
    expect(found[1]!.distanceM).toBeLessThanOrEqual(23);
  });

  it('the radius is the boundary: 50 m includes the 44 m point, excludes the 55 m one; 6 km includes everything', async () => {
    const r50 = (await repo.findNear(centre.latitude, centre.longitude, 50)).map((f) => f.id);
    expect(r50).toContain(ids.at44m);
    expect(r50).not.toContain(ids.at55mWest);
    expect(r50).not.toContain(ids.at5km);
    const r6k = (await repo.findNear(centre.latitude, centre.longitude, 6000)).map((f) => f.id);
    for (const id of Object.values(ids)) expect(r6k).toContain(id);
  });

  it('honours the limit and returns nothing where nothing is near', async () => {
    expect(await repo.findNear(centre.latitude, centre.longitude, 6000, 2)).toHaveLength(2);
    expect(await repo.findNear(-60, 120, 1000)).toEqual([]);
  });

  it('returns ids and distances only, never coordinates', async () => {
    const [first] = await repo.findNear(centre.latitude, centre.longitude, 30);
    expect(Object.keys(first!).sort()).toEqual(['distanceM', 'id']);
  });

  it('refuses invalid input without echoing the coordinates (the database error of tg_point would)', async () => {
    await expect(repo.findNear(91.5, 29, 100)).rejects.toThrow(RangeError);
    await expect(repo.findNear(91.5, 29, 100)).rejects.not.toThrow(/91\.5/);
    await expect(repo.findNear(41, 181, 100)).rejects.toThrow(RangeError);
    await expect(repo.findNear(Number.NaN, 29, 100)).rejects.toThrow(RangeError);
    await expect(repo.findNear(41, 29, 0)).rejects.toThrow(RangeError);
    await expect(repo.findNear(41, 29, MAX_NEARBY_RADIUS_M + 1)).rejects.toThrow(RangeError);
    await expect(repo.findNear(41, 29, 100, 0)).rejects.toThrow(RangeError);
    await expect(repo.findNear(41, 29, 100, 501)).rejects.toThrow(RangeError);
  });

  it('EXPLAIN: the repository query uses the GiST index locations_point_idx (small table, seqscan disabled)', async () => {
    const q = nearbyQuery(centre.latitude, centre.longitude, 30, 50);
    const plan = await withDb(async (c) => {
      await c.query('BEGIN');
      await c.query('SET LOCAL enable_seqscan = off');
      const rows = (await c.query(`EXPLAIN ${q.text}`, q.values)).rows;
      await c.query('ROLLBACK');
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).toMatch(/locations_point_idx/);
  });

  it('EXPLAIN: with 30 000 locations the planner picks the index by itself (no seqscan switch) and a 30 m search stays fast', async () => {
    await withDb((c) =>
      c.query(
        `INSERT INTO locations (point, city)
         SELECT tg_point(26 + random() * 19, 36 + random() * 6), 'phase6-bulk' FROM generate_series(1, 30000)`,
      ),
    );
    const q = nearbyQuery(centre.latitude, centre.longitude, 30, 50);
    const { plan, ms } = await withDb(async (c) => {
      await c.query('ANALYZE locations');
      const explained = (await c.query(`EXPLAIN (ANALYZE, FORMAT TEXT) ${q.text}`, q.values)).rows.map((r) => r['QUERY PLAN']).join('\n');
      const m = /Execution Time: ([\d.]+) ms/.exec(explained);
      return { plan: explained, ms: m ? Number(m[1]) : Number.NaN };
    });
    expect(plan).toMatch(/Index Scan.*locations_point_idx|Bitmap Index Scan on locations_point_idx/);
    expect(plan).not.toMatch(/Seq Scan on locations/);
    expect(ms).toBeLessThan(100);
  });
});

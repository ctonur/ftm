/**
 * Database hardening (ADR-0012): least-privilege runtime role, tamper protection, UUIDv7, integrity constraints and
 * the data-preserving migration. The "application role" below is the SAME kind of role the API runs as
 * (grants from infrastructure/docker/postgres/app-role-grants.sql, applied by test/global-setup.ts).
 */
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { createTestApp, photo, submitReport, validReport, withDb } from './helpers.js';
import { accessToken, newIdentity } from './token-factory.js';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function asApp<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.TEST_APP_DATABASE_URL;
  if (!url) throw new Error('TEST_APP_DATABASE_URL missing – global-setup did not run');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const denied = (c: pg.Client, sql: string, params: unknown[] = []) => expect(c.query(sql, params)).rejects.toThrow(/permission denied|must be (owner|superuser)|insufficient_privilege|only superusers|append-only|cannot be|immutable/i);

let app: INestApplication<App>;
const citizen = newIdentity(['CITIZEN']);
let auth: string;
let submitted: { id: string };
let draft: { id: string; evidenceId: string };

beforeAll(async () => {
  app = await createTestApp();
  auth = `Bearer ${await accessToken(citizen)}`;
  await request(app.getHttpServer()).get('/api/v1/me').set({ authorization: auth }).expect(200);
  submitted = await submitReport(app.getHttpServer(), auth);
  const d = await request(app.getHttpServer()).post('/api/v1/reports').set({ authorization: auth, 'idempotency-key': crypto.randomUUID() }).send(validReport({}, [photo()])).expect(201);
  draft = { id: d.body.data.id, evidenceId: d.body.data.evidence[0].id };
});
afterAll(async () => {
  await app?.close();
});

describe('the API runs as a least-privilege role', () => {
  it('is not a superuser and cannot create databases or roles', async () => {
    const r = await asApp((c) => c.query(`SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user`));
    expect(r.rows[0]).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false });
  });

  it('is the role the application under test really uses (not the owner)', async () => {
    const who = await withDb(async (c) => (await c.query(`SELECT usename, count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = 'tg_api_test' GROUP BY 1`)).rows);
    expect(who.length).toBeGreaterThan(0);
  });

  it('cannot change the schema (no DDL)', async () => {
    await asApp(async (c) => {
      await denied(c, 'CREATE TABLE intruder (id int)');
      await denied(c, 'DROP TABLE reports');
      await denied(c, 'ALTER TABLE reports ADD COLUMN x int');
      await denied(c, 'CREATE EXTENSION IF NOT EXISTS dblink');
    });
  });

  it('cannot switch the protective triggers off (not owner, not superuser)', async () => {
    await asApp(async (c) => {
      await denied(c, 'ALTER TABLE audit_logs DISABLE TRIGGER ALL');
      await denied(c, `SET session_replication_role = 'replica'`); // the classic trigger bypass
      await denied(c, 'DROP TRIGGER audit_logs_no_update ON audit_logs');
    });
  });

  it('can append to the audit log and read it, but never change or delete it (privileges AND trigger)', async () => {
    await asApp(async (c) => {
      const id = (await c.query(`INSERT INTO audit_logs (action, entity_type) VALUES ('test.privileges', 'report') RETURNING id::text`)).rows[0].id;
      expect((await c.query('SELECT 1 FROM audit_logs WHERE id = $1', [id])).rowCount).toBe(1);
      await denied(c, `UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [id]);
      await denied(c, 'DELETE FROM audit_logs WHERE id = $1', [id]);
      await denied(c, 'TRUNCATE audit_logs');
    });
  });

  it('cannot read migration bookkeeping, hard-delete reports/users/locations or edit the category catalogue', async () => {
    await asApp(async (c) => {
      await denied(c, 'SELECT * FROM _prisma_migrations');
      await denied(c, 'DELETE FROM reports');
      await denied(c, 'DELETE FROM users');
      await denied(c, 'DELETE FROM locations');
      await denied(c, `UPDATE violation_categories SET enabled = true`);
      await denied(c, 'DELETE FROM report_status_history');
      await denied(c, `UPDATE report_status_history SET reason = 'x'`);
      await denied(c, `UPDATE spatial_ref_sys SET srtext = ''`);
    });
  });

  it('has statement and lock timeouts so a runaway query cannot hold the pool', async () => {
    const r = await asApp(async (c) => (await c.query(`SHOW statement_timeout`)).rows[0].statement_timeout);
    expect(r).toBe('30s');
    await asApp(async (c) => {
      await c.query(`SET statement_timeout = '200ms'`);
      await expect(c.query('SELECT pg_sleep(2)')).rejects.toThrow(/statement timeout/i);
    });
  });
});

describe('tamper protection (even for a role that may write the table)', () => {
  it('verified evidence fingerprints are immutable', async () => {
    const ev = await withDb(async (c) => (await c.query(`SELECT id, status::text FROM evidence WHERE report_id = $1`, [submitted.id])).rows[0]);
    expect(ev.status).toBe('UPLOADED');
    await asApp(async (c) => {
      await denied(c, `UPDATE evidence SET sha256 = $2 WHERE id = $1`, [ev.id, 'a'.repeat(64)]);
      await denied(c, `UPDATE evidence SET server_sha256 = $2 WHERE id = $1`, [ev.id, 'a'.repeat(64)]);
      await denied(c, `UPDATE evidence SET storage_key = 'reports/x/evidence/y' WHERE id = $1`, [ev.id]);
      await denied(c, `UPDATE evidence SET size_bytes = 1 WHERE id = $1`, [ev.id]);
      await denied(c, `UPDATE evidence SET mime_type = 'image/png' WHERE id = $1`, [ev.id]);
      // …while the fields that legitimately change after verification stay writable (thumbnail job):
      await c.query(`UPDATE evidence SET processing_status = 'READY' WHERE id = $1`, [ev.id]);
    });
  });

  it('verified evidence of a submitted report cannot be deleted, not even with the retention setting from a normal role', async () => {
    const ev = await withDb(async (c) => (await c.query(`SELECT id FROM evidence WHERE report_id = $1`, [submitted.id])).rows[0]);
    await asApp(async (c) => {
      await denied(c, 'DELETE FROM evidence WHERE id = $1', [ev.id]);
      await c.query(`SET tg.allow_hard_delete = 'on'`); // any role may set a custom setting – it must not be enough
      await denied(c, 'DELETE FROM evidence WHERE id = $1', [ev.id]);
    });
  });

  it('a missing storage version (evidence verified before it was recorded) can be filled ONCE, then it is immutable too', async () => {
    const legacy = await withDb(async (c) => {
      const sha = 'b'.repeat(64);
      const row = (await c.query(
        `INSERT INTO evidence (report_id, kind, status, storage_key, mime_type, size_bytes, sha256, server_sha256, uploaded_at)
         VALUES ($1, 'PHOTO', 'UPLOADED', 'reports/legacy/evidence/' || gen_random_uuid(), 'image/jpeg', 10, $2, $2, now()) RETURNING id::text`,
        [draft.id, sha],
      )).rows[0];
      return row.id as string;
    });
    await asApp(async (c) => {
      await c.query(`UPDATE evidence SET storage_version_id = 'v-first' WHERE id = $1`, [legacy]); // NULL → value: the backfill
      await denied(c, `UPDATE evidence SET storage_version_id = 'v-second' WHERE id = $1`, [legacy]); // value → other: refused
      await denied(c, `UPDATE evidence SET storage_version_id = NULL WHERE id = $1`, [legacy]);
    });
    await withDb((c) => c.query('DELETE FROM evidence WHERE id = $1', [legacy])); // draft report → deletable; tidy up
  });

  it('a submitted report cannot be hard-deleted, even by the owner, unless the retention opt-in is used', async () => {
    await withDb(async (c) => {
      await expect(c.query('DELETE FROM reports WHERE id = $1', [submitted.id])).rejects.toThrow(/cannot be hard-deleted/);
      await c.query('BEGIN');
      await c.query(`SET LOCAL tg.allow_hard_delete = 'on'`);
      const tmp = (await c.query(`SELECT tg_hard_delete_allowed() AS ok`)).rows[0].ok;
      await c.query('ROLLBACK'); // never actually delete the fixture
      expect(tmp).toBe(true); // the owner (superuser) CAN opt in – the retention job path exists
    });
  });

  it('the application role can still discard evidence of a DRAFT (the legitimate path)', async () => {
    await asApp(async (c) => {
      const before = (await c.query('SELECT 1 FROM evidence WHERE id = $1', [draft.evidenceId])).rowCount;
      expect(before).toBe(1);
      await c.query('DELETE FROM evidence WHERE id = $1', [draft.evidenceId]);
      expect((await c.query('SELECT 1 FROM evidence WHERE id = $1', [draft.evidenceId])).rowCount).toBe(0);
    });
  });
});

describe('UUIDv7 for new rows (existing ids are never regenerated)', () => {
  it('uuid_generate_v7() returns RFC 9562 version-7 UUIDs that sort by time', async () => {
    const ids = await withDb(async (c) => {
      const out: string[] = [];
      for (let i = 0; i < 5; i++) {
        out.push((await c.query('SELECT uuid_generate_v7()::text AS id')).rows[0].id);
        await new Promise((r) => setTimeout(r, 3));
      }
      return out;
    });
    for (const id of ids) expect(id).toMatch(UUID_V7);
    expect([...ids].sort()).toEqual(ids);
    const ts = await withDb(async (c) => Number((await c.query(`SELECT (('x' || substr(replace(uuid_generate_v7()::text, '-', ''), 1, 12))::bit(48)::bigint) AS ms`)).rows[0].ms));
    expect(Math.abs(ts - Date.now())).toBeLessThan(5000); // the embedded timestamp is "now"
  });

  it('rows created by the database and by the application all get version-7 ids', async () => {
    const rows = await withDb(async (c) => ({
      reports: (await c.query(`SELECT id::text FROM reports WHERE id = $1`, [submitted.id])).rows,
      evidence: (await c.query(`SELECT id::text FROM evidence WHERE report_id = $1`, [submitted.id])).rows,
      locations: (await c.query(`SELECT l.id::text FROM locations l JOIN reports r ON r.location_id = l.id WHERE r.id = $1`, [submitted.id])).rows,
      history: (await c.query(`SELECT id::text FROM report_status_history WHERE report_id = $1`, [submitted.id])).rows,
      audit: (await c.query(`SELECT id::text FROM audit_logs WHERE entity_id = $1`, [submitted.id])).rows,
      users: (await c.query(`SELECT id::text FROM users WHERE external_subject = $1`, [citizen.sub])).rows,
    }));
    for (const [table, list] of Object.entries(rows)) {
      expect(list.length).toBeGreaterThan(0);
      for (const r of list) expect([table, r.id]).toEqual([table, expect.stringMatching(UUID_V7)]);
    }
  });

  it('every primary-key default is uuid_generate_v7()', async () => {
    const defaults = await withDb(async (c) =>
      (
        await c.query(`
          SELECT table_name, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'id' AND data_type = 'uuid' ORDER BY table_name`)
      ).rows,
    );
    expect(defaults.length).toBe(8);
    for (const d of defaults) expect([d.table_name, d.column_default]).toEqual([d.table_name, 'uuid_generate_v7()']);
  });
});

describe('integrity constraints added by the hardening migration', () => {
  it('rejects impossible UTC offsets, media dimensions and frame rates', async () => {
    await withDb(async (c) => {
      const ev = submitted.id;
      await expect(c.query(`UPDATE reports SET incident_utc_offset_min = 900 WHERE id = $1`, [ev])).rejects.toThrow(/reports_incident_offset_chk/);
      await expect(c.query(`UPDATE evidence SET captured_utc_offset_min = -841 WHERE report_id = $1`, [ev])).rejects.toThrow(/evidence_captured_offset_chk/);
      await expect(c.query(`UPDATE evidence SET width = 0 WHERE report_id = $1`, [ev])).rejects.toThrow(/evidence_media_dims_chk/);
      await expect(c.query(`UPDATE evidence SET fps = 0 WHERE report_id = $1`, [ev])).rejects.toThrow(/evidence_media_dims_chk/);
      await expect(c.query(`UPDATE evidence SET fps = 5000 WHERE report_id = $1`, [ev])).rejects.toThrow(/evidence_media_dims_chk/);
    });
  });

  it('tg_point() rejects out-of-range coordinates – a plain geography cast silently coerces them', async () => {
    await withDb(async (c) => {
      // The reason the function exists (documents PostGIS behaviour, protects against a regression of the assumption):
      const coerced = (await c.query(`SELECT ST_Y(ST_SetSRID(ST_MakePoint(28.9, 91), 4326)::geography::geometry) AS lat`)).rows[0].lat;
      expect(Math.abs(coerced)).toBeLessThanOrEqual(90);
      for (const [lon, lat] of [[28.9, 91], [28.9, -91], [181, 41], [-181, 41], [Number.NaN, 41], [28.9, Number.NaN]]) {
        await expect(c.query(`SELECT tg_point($1::float8, $2::float8)`, [lon, lat])).rejects.toThrow(/out of range/);
      }
      await expect(c.query(`SELECT tg_point(NULL, 41)`)).rejects.toThrow(/out of range/);
      for (const [lon, lat] of [[28.9784, 41.0082], [-180, -90], [180, 90], [0, 0]]) {
        expect((await c.query(`SELECT ST_AsText(tg_point($1::float8, $2::float8)::geometry) AS t`, [lon, lat])).rows[0].t).toBe(`POINT(${lon} ${lat})`);
      }
    });
  });

  it('refuses a draft that claims to be submitted, and the same file twice in one report', async () => {
    await withDb(async (c) => {
      await expect(c.query(`UPDATE reports SET submitted_at = now() WHERE id = $1`, [draft.id])).rejects.toThrow(/reports_draft_not_submitted_chk/);
      const ev = (await c.query(`SELECT sha256, size_bytes, mime_type, kind::text FROM evidence WHERE report_id = $1`, [submitted.id])).rows[0];
      await expect(
        c.query(`INSERT INTO evidence (report_id, kind, storage_key, mime_type, size_bytes, sha256) VALUES ($1, $2::media_kind, 'reports/dup/evidence/dup', $3, $4, $5)`, [submitted.id, ev.kind, ev.mime_type, ev.size_bytes, ev.sha256]),
      ).rejects.toThrow(/evidence_report_id_sha256_key/);
    });
  });

  it('keeps the status history append-only', async () => {
    await withDb(async (c) => {
      await expect(c.query(`UPDATE report_status_history SET reason = 'edited'`)).rejects.toThrow(/append-only/);
    });
  });
});

describe('migration 20261201120000_pre_phase7_hardening preserves existing data', () => {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const sql = (name: string) => readFileSync(new URL(`${name}/migration.sql`, migrationsDir), 'utf8');
  const down = readFileSync(new URL('../prisma/rollbacks/20261201120000_pre_phase7_hardening.down.sql', import.meta.url), 'utf8');
  const scratchName = 'tg_migration_scratch2_test';
  const scratchUrl = () => {
    const u = new URL(process.env.TEST_DATABASE_URL!);
    u.pathname = `/${scratchName}`;
    return u.toString();
  };
  const before = ['20261115000000_init', '20261115100000_auth_identity', '20261130000000_reporting_workflow', '20261130120000_media_upload_service'];

  beforeAll(async () => {
    await withDb(async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`);
      await c.query(`CREATE DATABASE ${scratchName}`);
    });
  });
  afterAll(async () => {
    await withDb((c) => c.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`));
  });

  it('keeps every row and identifier (random UUIDv4 included); only defaults and new columns change; the rollback restores the old state', async () => {
    const c = new pg.Client({ connectionString: scratchUrl() });
    await c.connect();
    try {
      for (const m of before) await c.query(sql(m));
      const u = (await c.query(`INSERT INTO users (email, full_name, updated_at) VALUES ('legacy@test.local','Legacy',now()) RETURNING id::text`)).rows[0].id;
      const loc = (await c.query(`INSERT INTO locations (point, accuracy_m) VALUES (ST_SetSRID(ST_MakePoint(28.97, 41.01), 4326)::geography, 7.5) RETURNING id::text`)).rows[0].id;
      const rep = (await c.query(
        `INSERT INTO reports (tracking_code, reporter_id, category, status, incident_at, location_id, submitted_at, updated_at)
         VALUES ('TG-LEGACY-1', $1, 'illegal_parking', 'SUBMITTED', now(), $2, now(), now()) RETURNING id::text`,
        [u, loc],
      )).rows[0].id;
      const ev = (await c.query(
        `INSERT INTO evidence (report_id, kind, status, storage_key, mime_type, size_bytes, sha256, server_sha256, uploaded_at)
         VALUES ($1, 'PHOTO', 'UPLOADED', 'reports/legacy/evidence/1', 'image/jpeg', 1000, repeat('a', 64), repeat('a', 64), now()) RETURNING id::text`,
        [rep],
      )).rows[0].id;
      const snapshot = async () => (await c.query(`SELECT (SELECT array_agg(id::text ORDER BY id) FROM users) AS u, (SELECT array_agg(id::text ORDER BY id) FROM reports) AS r, (SELECT array_agg(id::text ORDER BY id) FROM evidence) AS e, (SELECT array_agg(id::text ORDER BY id) FROM locations) AS l`)).rows[0];
      const ids = await snapshot();
      expect(ids).toEqual({ u: [u], r: [rep], e: [ev], l: [loc] });

      await c.query(sql('20261201120000_pre_phase7_hardening'));
      expect(await snapshot()).toEqual(ids); // nothing regenerated, nothing lost
      const legacy = (await c.query(`SELECT source::text, captured_at, mock_provider_detected FROM locations WHERE id = $1`, [loc])).rows[0];
      expect(legacy).toEqual({ source: 'UNKNOWN', captured_at: null, mock_provider_detected: null }); // honest: origin of old coordinates is unknown
      expect((await c.query(`SELECT incident_utc_offset_min FROM reports WHERE id = $1`, [rep])).rows[0].incident_utc_offset_min).toBeNull();
      const fresh = (await c.query(`INSERT INTO users (email, full_name, updated_at) VALUES ('new@test.local','New',now()) RETURNING id::text`)).rows[0].id;
      expect(fresh).toMatch(UUID_V7); // NEW rows get UUIDv7

      await c.query('CREATE TABLE _prisma_migrations (migration_name text)'); // the rollback script also edits Prisma's bookkeeping
      await c.query(down);
      const defaults = (await c.query(`SELECT DISTINCT column_default FROM information_schema.columns WHERE table_schema='public' AND column_name='id' AND data_type='uuid'`)).rows;
      expect(defaults).toEqual([{ column_default: 'gen_random_uuid()' }]);
      expect((await c.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='evidence' AND column_name IN ('width','height','fps','captured_utc_offset_min')`)).rows[0].n).toBe(0);
      const s = await snapshot();
      expect(s.u).toEqual([u, fresh].sort());
      expect({ r: s.r, e: s.e, l: s.l }).toEqual({ r: [rep], e: [ev], l: [loc] });
    } finally {
      await c.end();
    }
  });
});

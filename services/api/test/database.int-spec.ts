/**
 * Database connection & migration tests against the real PostgreSQL + PostGIS test database.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { testDbUrl, withDb } from './helpers.js';

const apiDir = new URL('..', import.meta.url).pathname;

describe('database connection', () => {
  it('connects and has PostGIS available', async () => {
    const version = await withDb(async (c) => (await c.query<{ v: string }>('SELECT postgis_lib_version() AS v')).rows[0]?.v);
    expect(version).toMatch(/^3\./);
  });
});

describe('database migrations', () => {
  it('prisma reports the schema as up to date', () => {
    const out = execFileSync('npx', ['prisma', 'migrate', 'status'], {
      cwd: apiDir,
      env: { ...process.env, DATABASE_URL: testDbUrl() },
      encoding: 'utf8',
    });
    expect(out).toMatch(/Database schema is up to date/);
  });

  it('migrated database has no drift from schema.prisma', () => {
    // exit code 0 = no difference; 2 = drift (execFileSync throws on non-zero).
    const out = execFileSync(
      'npx',
      ['prisma', 'migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--exit-code', '--script'],
      { cwd: apiDir, env: { ...process.env, DATABASE_URL: testDbUrl() }, encoding: 'utf8' },
    );
    expect(out).toMatch(/empty migration/i);
  });

  it('creates all entity tables with UUID primary keys', async () => {
    const rows = await withDb(async (c) =>
      (
        await c.query<{ table_name: string; data_type: string }>(`
          SELECT c.table_name, c.data_type FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.column_name = 'id' AND c.table_name <> '_prisma_migrations'
          ORDER BY c.table_name`)
      ).rows,
    );
    expect(rows).toEqual(
      ['audit_logs', 'evidence', 'evidence_derivatives', 'evidence_uploads', 'locations', 'report_status_history', 'reports', 'users'].map((t) => ({
        table_name: t,
        data_type: 'uuid',
      })),
    );
  });

  it('stores locations as PostGIS geography(Point,4326) with a GiST index', async () => {
    const { type, idx } = await withDb(async (c) => ({
      type: (await c.query<{ t: string }>(`SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'locations'::regclass AND attname = 'point'`)).rows[0]?.t,
      idx: (await c.query<{ d: string }>(`SELECT indexdef AS d FROM pg_indexes WHERE tablename = 'locations' AND indexname = 'locations_point_idx'`)).rows[0]?.d,
    }));
    expect(type).toBe('geography(Point,4326)');
    expect(idx).toMatch(/USING gist/i);
  });

  it('has no binary (bytea) columns – media live in object storage', async () => {
    const count = await withDb(async (c) =>
      Number((await c.query<{ n: string }>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'bytea'`)).rows[0]?.n),
    );
    expect(count).toBe(0);
  });

  it('enforces the evidence SHA-256 format at the database level', async () => {
    await expect(
      withDb((c) =>
        c.query(`INSERT INTO evidence (report_id, kind, storage_key, mime_type, size_bytes, sha256)
                 VALUES (gen_random_uuid(), 'PHOTO', 'k-' || gen_random_uuid(), 'image/jpeg', 10, 'NOT-A-HASH')`),
      ),
    ).rejects.toThrow(/evidence_sha256_hex_chk|violates/);
  });

  it('audit_logs is append-only (UPDATE, DELETE and TRUNCATE blocked)', async () => {
    await withDb(async (c) => {
      const id = (await c.query<{ id: string }>(`INSERT INTO audit_logs (action, entity_type) VALUES ('test.append_only', 'test') RETURNING id`)).rows[0]!.id;
      await expect(c.query(`UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [id])).rejects.toThrow(/append-only/);
      await expect(c.query(`DELETE FROM audit_logs WHERE id = $1`, [id])).rejects.toThrow(/append-only/);
      await expect(c.query(`TRUNCATE audit_logs`)).rejects.toThrow(/append-only/);
    });
  });
});

describe('migration 20261130000000_reporting_workflow preserves existing data', () => {
  const migrationsDir = new URL('../prisma/migrations/', import.meta.url);
  const sql = (name: string) => readFileSync(new URL(`${name}/migration.sql`, migrationsDir), 'utf8');
  const scratchName = 'tg_migration_scratch_test';
  const scratchUrl = () => {
    const u = new URL(testDbUrl());
    u.pathname = `/${scratchName}`;
    return u.toString();
  };

  beforeAll(async () => {
    await withDb(async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`);
      await c.query(`CREATE DATABASE ${scratchName}`);
    });
  });
  afterAll(async () => {
    await withDb((c) => c.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`));
  });

  it('keeps categories (enum → catalogue) and renamed statuses of old reports', async () => {
    const c = new pg.Client({ connectionString: scratchUrl() });
    await c.connect();
    try {
      await c.query(sql('20261115000000_init'));
      await c.query(sql('20261115100000_auth_identity'));
      const u = (await c.query(`INSERT INTO users (email, full_name, updated_at) VALUES ('old@test.local','Old',now()) RETURNING id`)).rows[0].id;
      const ins = (n: number, cat: string, status: string) =>
        c.query(
          `INSERT INTO reports (tracking_code, reporter_id, category, status, incident_at, updated_at)
           VALUES ($1, $2, $3::violation_category, $4::report_status, now(), now())`,
          [`TG-OLD-${n}`, u, cat, status],
        );
      await ins(1, 'ILLEGAL_PARKING', 'SUBMITTED');
      await ins(2, 'RED_LIGHT', 'FORWARDED_TO_AUTHORITY');
      await ins(3, 'OTHER', 'AI_PRE_SCREENED');

      await c.query(sql('20261130000000_reporting_workflow'));

      const rows = (await c.query(`SELECT tracking_code, category, status::text, submitted_at IS NOT NULL AS has_submitted_at FROM reports ORDER BY tracking_code`)).rows;
      expect(rows).toEqual([
        { tracking_code: 'TG-OLD-1', category: 'illegal_parking', status: 'SUBMITTED', has_submitted_at: true },
        { tracking_code: 'TG-OLD-2', category: 'red_light', status: 'APPROVED_FOR_REVIEW', has_submitted_at: true },
        { tracking_code: 'TG-OLD-3', category: 'other', status: 'PROCESSING', has_submitted_at: true },
      ]);
      const enabled = (await c.query(`SELECT code, label_tr FROM violation_categories WHERE enabled`)).rows;
      expect(enabled).toEqual([{ code: 'illegal_parking', label_tr: 'Yanlış Park' }]);
    } finally {
      await c.end();
    }
  });
});

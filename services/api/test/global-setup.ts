import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

/**
 * Integration-test global setup:
 *   1. Requires TEST_DATABASE_URL pointing at a database whose name ends in `_test`
 *      (guard against wiping a real database).
 *   2. Drops and recreates the `public` schema.
 *   3. Applies migrations with the real `prisma migrate deploy` (this IS the migration test).
 *   4. Creates a least-privilege role (same grants as production: infrastructure/docker/postgres/app-role-grants.sql) and
 *      exports its URL as TEST_APP_DATABASE_URL: the application under test connects as THAT role, never as the owner,
 *      so a missing privilege shows up as a test failure instead of a production surprise (ADR-0012).
 */
export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Run integration tests via `npm run test:integration` from the repo root ' +
        '(scripts/test-api-integration.sh), which provisions it.',
    );
  }
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to reset database '${dbName}': name must end with '_test'.`);
  }

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    // Extensions live in public; recreated by the migration itself.
  } finally {
    await client.end();
  }

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });

  const appUser = 'tg_api_test';
  const appPassword = randomBytes(18).toString('hex'); // regenerated every run, never stored
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query(
      `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${appUser}') THEN
         CREATE ROLE ${appUser} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; END IF; END $$`,
    );
    await admin.query(`ALTER ROLE ${appUser} WITH LOGIN PASSWORD '${appPassword}'`);
    await admin.query(`ALTER ROLE ${appUser} SET statement_timeout = '30s'`);
    const grants = readFileSync(new URL('../../../infrastructure/docker/postgres/app-role-grants.sql', import.meta.url), 'utf8').replaceAll(':"app_user"', `"${appUser}"`);
    await admin.query(grants);
  } finally {
    await admin.end();
  }
  const appUrl = new URL(url);
  appUrl.username = appUser;
  appUrl.password = appPassword;
  process.env.TEST_APP_DATABASE_URL = appUrl.toString();
}

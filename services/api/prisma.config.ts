import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Prisma 7 CLI config. DATABASE_URL comes from the environment (Compose, scripts) or a local
 * services/api/.env (git-ignored). When it is absent, a credential-less placeholder is used so
 * that `prisma generate` (which needs no database) works in CI and Docker builds; any command
 * that actually connects will fail clearly.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://localhost:5432/database_url_not_set',
  },
});

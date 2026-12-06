/**
 * Documentation must not drift from the implementation: the committed OpenAPI snapshot (which docs/api/api-inventory.md is
 * generated from) has to describe exactly the operations, access rules and rate-limit classes of the running API.
 * Failing here means: regenerate with  `curl …/api/docs/openapi.json > docs/api/openapi.json && node scripts/gen-api-inventory.mjs`.
 */
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { createTestApp } from './helpers.js';

type Op = { security?: unknown[]; 'x-roles'?: string[]; 'x-rate-limit'?: string; 'x-access'?: string; summary?: string };
const describeOps = (doc: { paths: Record<string, Record<string, Op>> }) => {
  const out: Record<string, unknown> = {};
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      out[`${method.toUpperCase()} ${path}`] = { protected: Boolean(op.security?.length), roles: op['x-roles'] ?? null, rate: op['x-rate-limit'] ?? 'standard', public: op['x-access'] === 'public' };
    }
  }
  return out;
};

describe('docs/api/openapi.json is the snapshot of the running API', () => {
  it('describes exactly the same operations, access rules and rate-limit classes', async () => {
    const app = await createTestApp();
    try {
      const live = (await request(app.getHttpServer()).get('/api/docs/openapi.json').expect(200)).body;
      const snapshot = JSON.parse(readFileSync(new URL('../../../docs/api/openapi.json', import.meta.url), 'utf8'));
      expect(snapshot.info.version).toBe(live.info.version);
      expect(describeOps(snapshot)).toEqual(describeOps(live));
    } finally {
      await app.close();
    }
  });

  it('every operation documents its error responses and is reachable under the versioned prefix', async () => {
    const snapshot = JSON.parse(readFileSync(new URL('../../../docs/api/openapi.json', import.meta.url), 'utf8'));
    for (const [path, item] of Object.entries<Record<string, { responses?: Record<string, unknown>; security?: unknown[] }>>(snapshot.paths)) {
      expect(path.startsWith('/api/v1/')).toBe(true);
      for (const [method, op] of Object.entries(item)) {
        if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
        if (op.security?.length) expect([method, path, Object.keys(op.responses ?? {}).includes('401')]).toEqual([method, path, true]);
      }
    }
  });
});

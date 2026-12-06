/**
 * Separate file on purpose: ConfigModule validates/caches env when AppModule is first
 * imported, and Jest gives each test file a fresh module registry. The env is changed
 * BEFORE AppModule is (dynamically) imported.
 */
import request from 'supertest';

process.env.SWAGGER_ENABLED = 'false';
const { createTestApp } = await import('./helpers.js');

describe('Swagger disabled (SWAGGER_ENABLED=false)', () => {
  it('does not serve Swagger UI or the OpenAPI document, while the API still works', async () => {
    const app = await createTestApp();
    try {
      await request(app.getHttpServer()).get('/api/docs').expect(404);
      await request(app.getHttpServer()).get('/api/docs/openapi.json').expect(404);
      await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    } finally {
      await app.close();
    }
  });
});

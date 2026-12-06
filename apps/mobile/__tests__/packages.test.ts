/**
 * Tests for shared workspace packages (run under the mobile Jest setup so they are
 * verified exactly as the app consumes them).
 */
import { REPORT_STATUSES, VIOLATION_CATEGORY_CODES } from '@trafik-gozu/shared-types';
import { incidentAtSchema, loginSchema } from '@trafik-gozu/validation';
import { ApiError, createApiClient } from '@trafik-gozu/api-client';
import { REPORT_STATUS_LABELS, VIOLATION_CATEGORIES } from '@/features/reports/labels';

describe('@trafik-gozu/shared-types', () => {
  it('has no status that represents an automatic fine (AI must not decide)', () => {
    for (const s of REPORT_STATUSES) expect(s).not.toMatch(/fine|ceza|penalt/i);
  });

  it('every category and status has a Turkish label', () => {
    expect(VIOLATION_CATEGORIES.map((c) => c.code)).toEqual([...VIOLATION_CATEGORY_CODES]);
    for (const s of REPORT_STATUSES) expect(REPORT_STATUS_LABELS[s]).toBeTruthy();
  });
});

describe('@trafik-gozu/validation', () => {
  it('accepts valid credentials and trims email', () => {
    const r = loginSchema.safeParse({ email: '  a@b.co ', password: '12345678' });
    expect(r.success && r.data.email).toBe('a@b.co');
  });

  it('rejects invalid email and short password', () => {
    const r = loginSchema.safeParse({ email: 'nope', password: '123' });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path[0]).sort()).toEqual(['email', 'password']);
  });

  it('rejects incident times in the future', () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    expect(incidentAtSchema.safeParse(future).success).toBe(false);
    expect(incidentAtSchema.safeParse(new Date().toISOString()).success).toBe(true);
  });
});

describe('@trafik-gozu/api-client', () => {
  const respond = (status: number, body: unknown) =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) } as Response);
  const pageMeta = { correlationId: 'c1', page: 2, pageSize: 5, totalItems: 7, totalPages: 2 };

  it('lists reports from /api/v1/reports with query params and bearer token, unwrapping the envelope', async () => {
    const fetchImpl = jest.fn(() => respond(200, { data: [], meta: pageMeta }));
    const client = createApiClient({ baseUrl: 'http://api.local/', getAccessToken: () => 'tok', fetchImpl });
    await expect(client.listReports({ page: 2, pageSize: 5, status: 'submitted' })).resolves.toEqual({ items: [], meta: pageMeta });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.local/api/v1/reports?page=2&pageSize=5&status=submitted');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('omits Authorization when there is no token', async () => {
    const fetchImpl = jest.fn(() => respond(200, { data: { status: 'ok' }, meta: {} }));
    await expect(createApiClient({ baseUrl: 'http://api.local', fetchImpl }).getHealth()).resolves.toEqual({ status: 'ok' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.local/api/v1/health');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('maps the API error envelope to ApiError (code, details, correlation id)', async () => {
    const fetchImpl = jest.fn(() =>
      respond(400, {
        error: { code: 'VALIDATION_FAILED', message: 'Request validation failed.', details: [{ field: 'pageSize', message: 'x' }] },
        meta: { correlationId: 'corr-1' },
      }),
    );
    await expect(createApiClient({ baseUrl: 'http://x', fetchImpl }).listReports()).rejects.toEqual(
      expect.objectContaining({ name: 'ApiError', status: 400, code: 'VALIDATION_FAILED', correlationId: 'corr-1', details: [{ field: 'pageSize', message: 'x' }] }),
    );
  });

  it('awaits an async token provider and calls GET /api/v1/me', async () => {
    const fetchImpl = jest.fn(() => respond(200, { data: { id: 'u1', roles: ['CITIZEN'] }, meta: {} }));
    const client = createApiClient({ baseUrl: 'http://api.local', getAccessToken: async () => 'async-tok', fetchImpl });
    await expect(client.me()).resolves.toEqual({ id: 'u1', roles: ['CITIZEN'] });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.local/api/v1/me');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer async-tok');
  });

  it('on 401 TOKEN_EXPIRED refreshes once and retries with the new token', async () => {
    let token = 'old';
    const expired = { error: { code: 'TOKEN_EXPIRED', message: 'Access token has expired.' }, meta: { correlationId: 'c' } };
    const fetchImpl = jest.fn((_url: string, init: RequestInit) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer old' ? respond(401, expired) : respond(200, { data: [], meta: {} }),
    );
    const onTokenExpired = jest.fn(async () => {
      token = 'new';
      return true;
    });
    const client = createApiClient({ baseUrl: 'http://x', getAccessToken: () => token, onTokenExpired, fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(client.listReports()).resolves.toMatchObject({ items: [] });
    expect(onTokenExpired).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not loop: a second TOKEN_EXPIRED after refresh surfaces as ApiError', async () => {
    const expired = { error: { code: 'TOKEN_EXPIRED', message: 'expired' }, meta: {} };
    const fetchImpl = jest.fn(() => respond(401, expired));
    const onTokenExpired = jest.fn(async () => true);
    const client = createApiClient({ baseUrl: 'http://x', getAccessToken: () => 't', onTokenExpired, fetchImpl });
    await expect(client.listReports()).rejects.toMatchObject({ status: 401, code: 'TOKEN_EXPIRED' });
    expect(onTokenExpired).toHaveBeenCalledTimes(1);
  });

  it('does not refresh on other 401s (e.g. TOKEN_INVALID)', async () => {
    const fetchImpl = jest.fn(() => respond(401, { error: { code: 'TOKEN_INVALID', message: 'x' }, meta: {} }));
    const onTokenExpired = jest.fn(async () => true);
    await expect(createApiClient({ baseUrl: 'http://x', onTokenExpired, fetchImpl }).me()).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    expect(onTokenExpired).not.toHaveBeenCalled();
  });

  it('throws ApiError for non-JSON failures', async () => {
    const fetchImpl = jest.fn(() => Promise.resolve({ ok: false, status: 503, json: () => Promise.reject(new Error('html')) } as unknown as Response));
    await expect(createApiClient({ baseUrl: 'http://x', fetchImpl }).getHealth()).rejects.toEqual(
      expect.objectContaining({ name: 'ApiError', status: 503, code: 'UNKNOWN' }),
    );
    expect(new ApiError(1, 'm')).toBeInstanceOf(Error);
  });
});

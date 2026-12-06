import type { IncomingMessage } from 'node:http';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Paginated } from './dto/api-response.js';
import { resolveCorrelationId } from './http/correlation-id.js';
import { PaginationQueryDto } from './pagination/pagination-query.dto.js';
import { buildStorageKey } from '../evidence/evidence.service.js';

const req = (h: Record<string, string>) => ({ headers: h }) as unknown as IncomingMessage;

describe('correlation id', () => {
  it('keeps a safe client-supplied id', () => {
    expect(resolveCorrelationId(req({ 'x-correlation-id': 'abc-123_XYZ:9' }))).toBe('abc-123_XYZ:9');
  });

  it('replaces unsafe or missing ids with a UUID (log-injection guard)', () => {
    const uuid = /^[0-9a-f-]{36}$/;
    expect(resolveCorrelationId(req({}))).toMatch(uuid);
    expect(resolveCorrelationId(req({ 'x-correlation-id': 'bad\nid injected' }))).toMatch(uuid);
    expect(resolveCorrelationId(req({ 'x-correlation-id': 'x'.repeat(500) }))).toMatch(uuid);
  });
});

describe('pagination', () => {
  const parse = (q: Record<string, unknown>) => plainToInstance(PaginationQueryDto, q);

  it('defaults to page 1 / size 20 and computes skip', () => {
    const p = parse({});
    expect([p.page, p.pageSize, p.skip]).toEqual([1, 20, 0]);
    expect(parse({ page: '3', pageSize: '10' }).skip).toBe(20);
  });

  it('rejects out-of-range values', () => {
    expect(validateSync(parse({ pageSize: '101' }))).not.toHaveLength(0);
    expect(validateSync(parse({ page: '0' }))).not.toHaveLength(0);
    expect(validateSync(parse({ page: 'abc' }))).not.toHaveLength(0);
  });

  it('computes totalPages', () => {
    expect(new Paginated([], 1, 20, 0).totalPages).toBe(0);
    expect(new Paginated([], 1, 20, 41).totalPages).toBe(3);
  });
});

describe('evidence storage key', () => {
  it('is derived from ids only (no user input)', () => {
    expect(buildStorageKey('r-1', 'e-1')).toBe('reports/r-1/evidence/e-1');
  });
});

describe('validation error detail parsing', () => {
  it('extracts field paths from class-validator messages', async () => {
    const { toDetail } = await import('./filters/all-exceptions.filter.js');
    expect(toDetail('location.latitude must be a latitude string or number')).toMatchObject({ field: 'location.latitude' });
    expect(toDetail('property reporterId should not exist')).toMatchObject({ field: 'reporterId' });
    expect(toDetail('evidence.0.sha256 must be a 64-character hex string')).toMatchObject({ field: 'evidence.0.sha256' });
    expect(toDetail('At least one field must be provided')).toEqual({ message: 'At least one field must be provided' });
  });
});

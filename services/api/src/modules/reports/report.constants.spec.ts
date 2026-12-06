import { readFileSync } from 'node:fs';
import { ReportStatus } from '../../generated/prisma/enums.js';
import { APP_VERSION } from '../../version.js';
import { ALLOWED_MIME_TYPES } from './dto/report-request.dto.js';
import { CATEGORY_CODE_PATTERN, REPORT_STATUSES, STATUS_TRANSITIONS, fromDbStatus, toDbStatus } from './report.constants.js';

const root = new URL('../../../../../', import.meta.url);

/** Extracts `export const NAME = [ '...', ... ] as const` string literals from a TS source. */
function readConstArray(file: URL, name: string): string[] {
  const src = readFileSync(file, 'utf8');
  const body = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`).exec(src)?.[1];
  if (!body) throw new Error(`${name} not found in ${file.pathname}`);
  return [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

describe('API ↔ shared-types ↔ database contract', () => {
  const sharedTypes = new URL('packages/shared-types/src/index.ts', root);

  it('statuses match packages/shared-types and the Phase 4 specification', () => {
    expect([...REPORT_STATUSES]).toEqual(readConstArray(sharedTypes, 'REPORT_STATUSES'));
    expect(REPORT_STATUSES.map(toDbStatus)).toEqual(['DRAFT', 'SUBMITTED', 'PROCESSING', 'UNDER_REVIEW', 'APPROVED_FOR_REVIEW', 'REJECTED', 'CLOSED']);
  });

  it('every API status maps to a DB enum and back', () => {
    expect(REPORT_STATUSES.map(toDbStatus).sort()).toEqual(Object.values(ReportStatus).sort());
    for (const s of REPORT_STATUSES) expect(fromDbStatus(toDbStatus(s))).toBe(s);
  });

  it('every status has an entry in the transition table', () => {
    expect(Object.keys(STATUS_TRANSITIONS).sort()).toEqual([...REPORT_STATUSES].sort());
  });

  it('all shared-types category codes are valid catalogue codes', () => {
    for (const c of readConstArray(sharedTypes, 'VIOLATION_CATEGORY_CODES')) expect(c).toMatch(CATEGORY_CODE_PATTERN);
  });

  it('accepted evidence MIME types equal what the mobile app can produce', () => {
    const mobile = new URL('apps/mobile/src/features/report/media.ts', root);
    expect([...ALLOWED_MIME_TYPES].sort()).toEqual(readConstArray(mobile, 'SUPPORTED_MIME_TYPES').sort());
  });

  it('APP_VERSION matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('services/api/package.json', root), 'utf8')) as { version: string };
    expect(APP_VERSION).toBe(pkg.version);
  });
});

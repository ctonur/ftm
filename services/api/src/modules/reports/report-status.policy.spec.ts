import { AppException } from '../common/errors.js';
import { assertTransitionAllowed } from './report-status.policy.js';
import { REPORT_STATUSES, STATUS_TRANSITIONS } from './report.constants.js';

const citizen = { userId: 'u1', roles: ['CITIZEN'] as const, isReporter: true };
const reviewer = { userId: 'r1', roles: ['CITIZEN', 'REVIEWER'] as const, isReporter: false };

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
    return undefined;
  } catch (e) {
    return e instanceof AppException ? e.code : 'UNEXPECTED';
  }
}

describe('report status policy', () => {
  it('has no status representing an automatic fine (ADR-0005)', () => {
    for (const s of REPORT_STATUSES) expect(s).not.toMatch(/fine|ceza|penalt/i);
  });

  it('reviewer can move under_review → approved_for_review', () => {
    expect(codeOf(() => assertTransitionAllowed('under_review', 'approved_for_review', reviewer))).toBeUndefined();
  });

  it('citizen cannot make review decisions', () => {
    expect(codeOf(() => assertTransitionAllowed('submitted', 'under_review', citizen))).toBe('FORBIDDEN');
    expect(codeOf(() => assertTransitionAllowed('under_review', 'rejected', citizen, 'x'))).toBe('FORBIDDEN');
  });

  it('nobody can set processing through the API (system only)', () => {
    expect(codeOf(() => assertTransitionAllowed('submitted', 'processing', reviewer))).toBe('FORBIDDEN');
  });

  it('draft → submitted is only possible via the submit endpoint (evidence checks)', () => {
    expect(codeOf(() => assertTransitionAllowed('draft', 'submitted', citizen))).toBe('INVALID_STATUS_TRANSITION');
  });

  it('reviewers can move processing → under_review and close decided reports', () => {
    expect(codeOf(() => assertTransitionAllowed('processing', 'under_review', reviewer))).toBeUndefined();
    expect(codeOf(() => assertTransitionAllowed('approved_for_review', 'closed', reviewer))).toBeUndefined();
    expect(codeOf(() => assertTransitionAllowed('rejected', 'closed', reviewer))).toBeUndefined();
  });

  it('no status implies acceptance by an authority (EGM) or a fine', () => {
    for (const s of REPORT_STATUSES) expect(s).not.toMatch(/accepted|egm|authority|fine|ceza/i);
  });

  it('rejects undefined transitions', () => {
    expect(codeOf(() => assertTransitionAllowed('submitted', 'closed', reviewer))).toBe('INVALID_STATUS_TRANSITION');
    expect(codeOf(() => assertTransitionAllowed('closed', 'submitted', reviewer))).toBe('INVALID_STATUS_TRANSITION');
  });

  it('rejection requires a reason', () => {
    expect(codeOf(() => assertTransitionAllowed('under_review', 'rejected', reviewer))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => assertTransitionAllowed('under_review', 'rejected', reviewer, '  '))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => assertTransitionAllowed('under_review', 'rejected', reviewer, 'Plaka okunmuyor'))).toBeUndefined();
  });


  it('closed is terminal', () => {
    expect(Object.keys(STATUS_TRANSITIONS.closed)).toHaveLength(0);
  });
});

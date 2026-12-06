import { HttpStatus } from '@nestjs/common';
import type { AppRole } from '../auth/token-verifier.service.js';
import { AppException, ErrorCode } from '../common/errors.js';
import { REASON_REQUIRED, STATUS_TRANSITIONS, isReviewer, type ReportStatusCode } from './report.constants.js';

export interface TransitionActor {
  userId: string;
  roles: readonly AppRole[];
  isReporter: boolean;
}

/** Pure policy: throws if `actor` may not move a report from `from` to `to`. */
export function assertTransitionAllowed(
  from: ReportStatusCode,
  to: ReportStatusCode,
  actor: TransitionActor,
  reason?: string,
): void {
  const required = STATUS_TRANSITIONS[from][to];
  if (!required) {
    throw new AppException(
      ErrorCode.INVALID_STATUS_TRANSITION,
      `Status cannot change from '${from}' to '${to}'.`,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  if (required === 'submit') {
    throw new AppException(
      ErrorCode.INVALID_STATUS_TRANSITION,
      `Use POST /api/v1/reports/{id}/submit to submit a draft (all evidence must be uploaded first).`,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  if (required === 'system') {
    throw new AppException(
      ErrorCode.FORBIDDEN,
      `Status '${to}' is set by the system and cannot be set through the API.`,
      HttpStatus.FORBIDDEN,
    );
  }
  if (required === 'reviewer' && !isReviewer(actor.roles)) {
    throw new AppException(ErrorCode.FORBIDDEN, 'Only reviewers can make review decisions.', HttpStatus.FORBIDDEN);
  }
  if (required === 'reporter' && !actor.isReporter) {
    throw new AppException(ErrorCode.FORBIDDEN, 'Only the reporter can submit this report.', HttpStatus.FORBIDDEN);
  }
  if (REASON_REQUIRED.has(to) && !reason?.trim()) {
    throw new AppException(
      ErrorCode.VALIDATION_FAILED,
      'Request validation failed.',
      HttpStatus.BAD_REQUEST,
      [{ field: 'statusReason', message: `statusReason is required when status is '${to}'` }],
    );
  }
}

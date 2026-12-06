import { HttpException, HttpStatus } from '@nestjs/common';

/** Stable, machine-readable error codes returned in `error.code`. */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  BAD_REQUEST: 'BAD_REQUEST',
  NOT_FOUND: 'NOT_FOUND',
  REPORT_NOT_FOUND: 'REPORT_NOT_FOUND',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  CONFLICT: 'CONFLICT',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  EVIDENCE_INCOMPLETE: 'EVIDENCE_INCOMPLETE',
  EVIDENCE_INTEGRITY_FAILED: 'EVIDENCE_INTEGRITY_FAILED',
  UPLOAD_INTERRUPTED: 'UPLOAD_INTERRUPTED',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  LENGTH_REQUIRED: 'LENGTH_REQUIRED',
  EVIDENCE_TYPE_MISMATCH: 'EVIDENCE_TYPE_MISMATCH',
  EVIDENCE_DURATION_EXCEEDED: 'EVIDENCE_DURATION_EXCEEDED',
  EVIDENCE_UNREADABLE: 'EVIDENCE_UNREADABLE',
  EVIDENCE_ALREADY_UPLOADED: 'EVIDENCE_ALREADY_UPLOADED',
  DUPLICATE_EVIDENCE: 'DUPLICATE_EVIDENCE',
  EVIDENCE_NOT_AVAILABLE: 'EVIDENCE_NOT_AVAILABLE',
  UPLOAD_NOT_FOUND: 'UPLOAD_NOT_FOUND',
  UPLOAD_EXPIRED: 'UPLOAD_EXPIRED',
  UPLOAD_INCOMPLETE: 'UPLOAD_INCOMPLETE',
  UPLOAD_IN_PROGRESS: 'UPLOAD_IN_PROGRESS',
  UPLOAD_CHANGED: 'UPLOAD_CHANGED',
  UPLOAD_LIMIT_REACHED: 'UPLOAD_LIMIT_REACHED',
  INVALID_STATUS_TRANSITION: 'INVALID_STATUS_TRANSITION',
  UNAUTHORIZED: 'UNAUTHORIZED',
  TOKEN_INVALID: 'TOKEN_INVALID',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  FORBIDDEN: 'FORBIDDEN',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface ErrorDetailShape {
  field?: string;
  message: string;
}

/** Domain exception carrying a stable code. Mapped to the error envelope by AllExceptionsFilter. */
export class AppException extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
    public readonly details?: ErrorDetailShape[],
  ) {
    super(message, status);
  }
}

export class NotFoundAppException extends AppException {
  constructor(code: ErrorCode, message: string) {
    super(code, message, HttpStatus.NOT_FOUND);
  }
}

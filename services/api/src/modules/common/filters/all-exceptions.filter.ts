import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import { Prisma } from '../../../generated/prisma/client.js';
import { RequestContext } from '../context/request-context.js';
import { AppException, ErrorCode, type ErrorDetailShape } from '../errors.js';

interface MappedError {
  status: number;
  code: string;
  message: string;
  details?: ErrorDetailShape[];
}

const STATUS_CODES: Record<number, ErrorCode> = {
  400: ErrorCode.BAD_REQUEST,
  401: ErrorCode.UNAUTHORIZED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  429: ErrorCode.RATE_LIMITED,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};

/**
 * Centralised exception handling: every error leaves the API in the same envelope,
 * with the correlation id. Internal details (stack traces, SQL) are logged, never returned.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const mapped = this.map(exception);
    const correlationId = RequestContext.correlationId() ?? 'unknown';

    if (mapped.status >= 500) {
      this.logger.error({ err: exception, correlationId, code: mapped.code }, 'Unhandled error');
    } else {
      this.logger.warn({ correlationId, code: mapped.code, status: mapped.status }, mapped.message);
    }

    res.status(mapped.status).json({
      error: { code: mapped.code, message: mapped.message, ...(mapped.details ? { details: mapped.details } : {}) },
      meta: { correlationId },
    });
  }

  private map(exception: unknown): MappedError {
    if (exception instanceof AppException) {
      return {
        status: exception.getStatus(),
        code: exception.code,
        message: exception.message,
        details: exception.details,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      // ValidationPipe → BadRequestException with message: string[]
      if (status === HttpStatus.BAD_REQUEST && typeof body === 'object' && body && Array.isArray((body as { message?: unknown }).message)) {
        const messages = (body as { message: string[] }).message;
        return {
          status,
          code: ErrorCode.VALIDATION_FAILED,
          message: 'Request validation failed.',
          details: messages.map(toDetail),
        };
      }
      const message =
        typeof body === 'string' ? body : ((body as { message?: string }).message ?? exception.message);
      return { status, code: STATUS_CODES[status] ?? `HTTP_${status}`, message };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2025') {
        return { status: 404, code: ErrorCode.NOT_FOUND, message: 'Resource not found.' };
      }
      if (exception.code === 'P2002') {
        return { status: 409, code: ErrorCode.CONFLICT, message: 'Resource already exists.' };
      }
      if (exception.code === 'P2003') {
        return { status: 400, code: ErrorCode.BAD_REQUEST, message: 'Referenced resource does not exist.' };
      }
    }

    if (exception instanceof Prisma.PrismaClientInitializationError) {
      return { status: 503, code: ErrorCode.SERVICE_UNAVAILABLE, message: 'Database is unavailable.' };
    }

    return { status: 500, code: ErrorCode.INTERNAL_ERROR, message: 'An unexpected error occurred.' };
  }
}

/**
 * class-validator messages start with the property path ("category must be …",
 * "location.latitude must …"); whitelist violations read "property <path> should not exist".
 */
export function toDetail(message: string): ErrorDetailShape {
  const field =
    /^property ([A-Za-z0-9_.[\]]+) should not exist$/.exec(message)?.[1] ??
    // camelCase/dotted path followed by a class-validator verb ("must", "should", "is", "has")
    /^([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s(?:must|should|is|has)\b/.exec(message)?.[1];
  return field ? { field, message } : { message };
}

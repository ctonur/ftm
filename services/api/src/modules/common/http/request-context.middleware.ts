import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { RequestContext } from '../context/request-context.js';
import { genReqId } from './correlation-id.js';
import type { TraceContext } from './trace-context.js';

/**
 * Binds the correlation id (already assigned by pino-http as req.id) to an
 * AsyncLocalStorage context for the rest of the request.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const correlationId = typeof req.id === 'string' && req.id ? req.id : genReqId(req, res);
    const trace = (req as Request & { traceContext?: TraceContext }).traceContext;
    RequestContext.run({ correlationId, ip: req.ip, ...(trace ? { traceId: trace.traceId, spanId: trace.spanId } : {}) }, next);
  }
}

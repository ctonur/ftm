import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveTraceContext, type TraceContext } from './trace-context.js';

export const CORRELATION_HEADER = 'x-correlation-id';

/** Accept a client-supplied id only if it is short and safe to log; otherwise generate one. */
const SAFE_ID = /^[A-Za-z0-9._:-]{8,100}$/;

export function resolveCorrelationId(req: IncomingMessage): string {
  const raw = req.headers[CORRELATION_HEADER];
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  return candidate && SAFE_ID.test(candidate) ? candidate : randomUUID();
}

/**
 * Used as pino-http's `genReqId`: runs first for every request, so the id is
 * available to logging, the response header and the request context.
 */
export function genReqId(req: IncomingMessage, res: ServerResponse): string {
  const id = resolveCorrelationId(req);
  res.setHeader(CORRELATION_HEADER, id);
  // Same hook, same moment: join/start the W3C trace so the logger, the context and the response all agree.
  const trace = resolveTraceContext(req);
  (req as IncomingMessage & { traceContext?: TraceContext }).traceContext = trace;
  res.setHeader(TRACE_HEADER, trace.traceId);
  return id;
}

export const TRACE_HEADER = 'x-trace-id';

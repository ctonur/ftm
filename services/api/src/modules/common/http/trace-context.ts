import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/**
 * W3C Trace Context (https://www.w3.org/TR/trace-context/) – the propagation format that OpenTelemetry, Istio/Envoy,
 * Jaeger and Tempo all understand. The API joins an incoming trace (so a request that crossed an ingress or service-mesh
 * sidecar keeps ONE trace id) or starts a new one, and puts `trace_id` / `span_id` on every log line. Exporting spans needs
 * the OpenTelemetry SDK, which is deliberately not part of the local MVP (docs/observability/observability-architecture.md).
 */
export interface TraceContext {
  /** 32 lowercase hex characters, never all zeros. */
  traceId: string;
  /** This API's own span for the request (16 hex characters). */
  spanId: string;
  /** The caller's span, when a valid traceparent arrived. */
  parentSpanId?: string;
  /** 01 = the caller sampled this trace. */
  traceFlags: string;
}

const HEX32 = /^[0-9a-f]{32}$/;
const HEX16 = /^[0-9a-f]{16}$/;
const HEX2 = /^[0-9a-f]{2}$/;

/** Returns the caller's context, or null when the header is absent or malformed (malformed = ignored, never trusted). */
export function parseTraceparent(header: string | undefined): { traceId: string; parentSpanId: string; traceFlags: string } | null {
  if (!header || header.length > 512) return null;
  const parts = header.trim().toLowerCase().split('-');
  const [version, traceId, parentSpanId, flags] = parts;
  if (parts.length < 4 || !version || !traceId || !parentSpanId || !flags) return null;
  if (!HEX2.test(version) || version === 'ff') return null;
  if (version === '00' && parts.length !== 4) return null; // version 00 has exactly four fields
  if (!HEX32.test(traceId) || /^0+$/.test(traceId) || !HEX16.test(parentSpanId) || /^0+$/.test(parentSpanId) || !HEX2.test(flags)) return null;
  return { traceId, parentSpanId, traceFlags: flags };
}

function randomHex(bytes: number): string {
  let hex = randomBytes(bytes).toString('hex');
  while (/^0+$/.test(hex)) hex = randomBytes(bytes).toString('hex'); // all-zero ids are invalid
  return hex;
}

/** Joins the caller's trace when there is one; always creates a new span id for this hop. */
export function resolveTraceContext(req: IncomingMessage): TraceContext {
  const raw = req.headers['traceparent'];
  const incoming = parseTraceparent(Array.isArray(raw) ? raw[0] : raw);
  return {
    traceId: incoming?.traceId ?? randomHex(16),
    spanId: randomHex(8),
    ...(incoming ? { parentSpanId: incoming.parentSpanId } : {}),
    traceFlags: incoming?.traceFlags ?? '00',
  };
}

export const formatTraceparent = (c: TraceContext): string => `00-${c.traceId}-${c.spanId}-${c.traceFlags}`;

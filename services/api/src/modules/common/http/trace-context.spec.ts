import type { IncomingMessage } from 'node:http';
import { formatTraceparent, parseTraceparent, resolveTraceContext } from './trace-context.js';

const TID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SID = '00f067aa0ba902b7';
const req = (traceparent?: string) => ({ headers: traceparent === undefined ? {} : { traceparent } }) as unknown as IncomingMessage;

describe('parseTraceparent', () => {
  it('accepts the example from the W3C specification', () => {
    expect(parseTraceparent(`00-${TID}-${SID}-01`)).toEqual({ traceId: TID, parentSpanId: SID, traceFlags: '01' });
  });

  it('is case-insensitive and accepts future versions with extra fields', () => {
    expect(parseTraceparent(`00-${TID.toUpperCase()}-${SID.toUpperCase()}-00`)?.traceId).toBe(TID);
    expect(parseTraceparent(`01-${TID}-${SID}-01-extra`)?.traceId).toBe(TID);
  });

  it.each([
    ['empty', ''],
    ['too few fields', `00-${TID}-${SID}`],
    ['version ff', `ff-${TID}-${SID}-01`],
    ['version 00 with extra field', `00-${TID}-${SID}-01-x`],
    ['all-zero trace id', `00-${'0'.repeat(32)}-${SID}-01`],
    ['all-zero span id', `00-${TID}-${'0'.repeat(16)}-01`],
    ['short trace id', `00-abc-${SID}-01`],
    ['non-hex', `00-${'g'.repeat(32)}-${SID}-01`],
    ['injection attempt', `00-${TID}-${SID}-01\r\nX-Evil: 1`],
    ['oversized', 'a'.repeat(600)],
  ])('ignores a malformed header (%s)', (_n, value) => {
    expect(parseTraceparent(value)).toBeNull();
  });
});

describe('resolveTraceContext', () => {
  it('joins the caller\'s trace and creates its own span', () => {
    const c = resolveTraceContext(req(`00-${TID}-${SID}-01`));
    expect(c).toMatchObject({ traceId: TID, parentSpanId: SID, traceFlags: '01' });
    expect(c.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(c.spanId).not.toBe(SID);
  });

  it('starts a new trace without a header or with a bad one', () => {
    for (const r of [req(), req('garbage')]) {
      const c = resolveTraceContext(r);
      expect(c.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(c.parentSpanId).toBeUndefined();
      expect(c.traceFlags).toBe('00');
    }
  });

  it('never produces an all-zero id and round-trips through formatTraceparent', () => {
    const c = resolveTraceContext(req());
    expect(c.traceId).not.toMatch(/^0+$/);
    expect(parseTraceparent(formatTraceparent(c))).toMatchObject({ traceId: c.traceId, parentSpanId: c.spanId });
  });
});

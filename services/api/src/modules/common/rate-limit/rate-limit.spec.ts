import { MemoryRateLimitStore } from './rate-limit.js';

const W = 60_000;

describe('MemoryRateLimitStore (sliding-window counter)', () => {
  it('counts requests inside one window', () => {
    const s = new MemoryRateLimitStore();
    const t = 10 * W + 1000;
    expect([1, 2, 3].map((i) => s.hit('k', W, t + i).count)).toEqual([1, 2, 3]);
  });

  it('keeps keys independent', () => {
    const s = new MemoryRateLimitStore();
    const t = 10 * W;
    s.hit('a', W, t);
    s.hit('a', W, t);
    expect(s.hit('b', W, t).count).toBe(1);
  });

  it('weighs the previous window so a burst at the boundary is NOT doubled', () => {
    const s = new MemoryRateLimitStore();
    const w0 = 10 * W;
    for (let i = 0; i < 100; i++) s.hit('k', W, w0 + 59_000 + i); // 100 requests in the last second of window 0
    // 1 s into window 1 the previous window still counts for ~98 %:
    const d = s.hit('k', W, w0 + W + 1000);
    expect(d.count).toBeGreaterThan(95);
    expect(d.count).toBeLessThanOrEqual(101);
  });

  it('forgets traffic after two idle windows', () => {
    const s = new MemoryRateLimitStore();
    const t = 10 * W;
    for (let i = 0; i < 50; i++) s.hit('k', W, t);
    expect(s.hit('k', W, t + 3 * W).count).toBe(1);
  });

  it('reports a retry delay inside the window', () => {
    const s = new MemoryRateLimitStore();
    const t = 10 * W + 15_000;
    expect(s.hit('k', W, t).retryAfterMs).toBe(45_000);
  });

  it('drops idle keys so memory cannot grow without bound (rotating IPs)', () => {
    const s = new MemoryRateLimitStore();
    const t = 10 * W;
    for (let i = 0; i < 1000; i++) s.hit(`ip:${i}`, W, t);
    expect(s.size).toBe(1000);
    s.hit('fresh', W, t + 3 * W); // triggers the sweep
    expect(s.size).toBe(1);
  });
});

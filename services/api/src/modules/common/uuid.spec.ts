import { createUuidV7, uuidv7, uuidv7Timestamp } from './uuid.js';

const fixed = (t: number) => createUuidV7(() => t);

describe('uuidv7', () => {
  it('is a valid RFC 9562 version-7 / variant-10 UUID', () => {
    for (let i = 0; i < 200; i++) expect(uuidv7()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('encodes the creation time in milliseconds', () => {
    const t = Date.UTC(2026, 11, 1, 12, 30, 15, 123);
    expect(uuidv7Timestamp(fixed(t)())).toBe(t);
    expect(uuidv7Timestamp('3f6e1c0a-9b7d-4d52-8a1e-0c7b2f5d9e44')).toBeNull(); // a v4 UUID
  });

  it('sorts by creation time (lexicographic order of the string form)', () => {
    let t = 1;
    const gen = createUuidV7(() => t);
    const ids = [1, 5, 1000, 123456789, Date.now()].map((x) => ((t = x), gen()));
    expect([...ids].sort()).toEqual(ids);
  });

  it('is STRICTLY increasing within one process, even inside one millisecond', () => {
    const gen = fixed(Date.now() + 10_000);
    const ids = Array.from({ length: 3000 }, () => gen());
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('stays increasing when the per-millisecond counter overflows', () => {
    const gen = fixed(5_000_000);
    const ids = Array.from({ length: 10_000 }, () => gen()); // > 4096 ids in one millisecond
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('never goes backwards when the clock steps back', () => {
    let t = 2_000_000;
    const gen = createUuidV7(() => t);
    const a = gen();
    t = 1_000_000;
    expect(gen() > a).toBe(true);
  });

  it('the process-wide generator is increasing as well', () => {
    const ids = Array.from({ length: 2000 }, () => uuidv7());
    expect([...ids].sort()).toEqual(ids);
  });
});

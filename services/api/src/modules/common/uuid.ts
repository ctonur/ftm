import { randomBytes } from 'node:crypto';

/**
 * UUIDv7 (RFC 9562): 48-bit Unix timestamp in milliseconds followed by random bits, so identifiers created by the
 * application sort roughly by creation time and keep B-tree inserts local (ADR-0012). The database generates the
 * same layout for rows it creates itself (`uuid_generate_v7()`), so both paths are interchangeable.
 *
 * Privacy note: the creation time (ms) is readable from the id. The same moment is already exposed as `createdAt`,
 * and the remaining 74 random bits keep identifiers unguessable – authorization never relies on id secrecy anyway.
 */
export function createUuidV7(clock: () => number = Date.now): () => string {
  let lastMs = 0;
  let counter = 0;
  return () => {
    const b = randomBytes(16);
    // RFC 9562 §6.2 method 1: within one millisecond a 12-bit counter in `rand_a` keeps ids STRICTLY increasing in this
    // process, so `ORDER BY id` is a deterministic tie-breaker that equals creation order (e.g. evidence rows that
    // share one transaction timestamp). If the counter overflows or the clock steps back, the timestamp is advanced.
    let ms = Math.max(clock(), lastMs);
    if (ms === lastMs) {
      counter += 1;
      if (counter > 0xfff) {
        ms += 1;
        counter = randomBytes(2).readUInt16BE(0) & 0x7ff;
      }
    } else {
      counter = randomBytes(2).readUInt16BE(0) & 0x7ff; // start in the lower half so a burst cannot overflow quickly
    }
    lastMs = ms;
    b.writeUIntBE(ms, 0, 6);
    b[6] = 0x70 | (counter >> 8); // version 7 + counter high nibble
    b[7] = counter & 0xff;
    b[8] = (b[8]! & 0x3f) | 0x80; // variant 10xx
    const h = b.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
}

/** Process-wide generator (system clock). */
export const uuidv7 = createUuidV7();

/** Millisecond timestamp encoded in a UUIDv7, or null if the value is not a v7 UUID. */
export function uuidv7Timestamp(id: string): number | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return null;
  return parseInt(id.replace(/-/g, '').slice(0, 12), 16);
}

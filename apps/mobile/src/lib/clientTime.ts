import { isoWithOffset } from '@/features/report/time';

/**
 * Wraps `fetch` so that report creation carries `X-Client-Time` (device clock, ISO-8601 with offset) generated at SEND time
 * of every attempt, not when the draft was prepared. The server measures `clockSkewSec` once from it; stamping at send time
 * means a draft prepared offline and sent hours later is not flagged for clock skew (docs/location/gps-and-time.md §6.3).
 *
 * Only `POST {apiRoot}/reports` (the draft creation) gets the header. It is a claim, never trusted by the server on its own.
 * Interim solution: packages/api-client (owner: web) should expose this itself (TG-0039); then this wrapper goes away.
 *
 * @param base The underlying fetch.
 * @param apiRoot API root including the version prefix, e.g. `http://localhost:8080/api/v1`.
 * @param now Test seam.
 */
export function withClientTime(base: typeof fetch, apiRoot: string, now: () => Date = () => new Date()): typeof fetch {
  const target = `${apiRoot.replace(/\/+$/, '')}/reports`;
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const isCreate = (init?.method ?? 'GET').toUpperCase() === 'POST' && url.split(/[?#]/)[0] === target;
    if (!isCreate) return base(input, init);
    return base(input, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), 'X-Client-Time': isoWithOffset(now()) } });
  }) as typeof fetch;
}

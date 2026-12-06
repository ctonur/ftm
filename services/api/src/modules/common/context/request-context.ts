import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContextStore {
  correlationId: string;
  /** W3C trace context of this request (joined from `traceparent` or newly started). */
  traceId?: string;
  spanId?: string;
  ip?: string;
  /** Authenticated user id. Authentication arrives in a later phase. */
  userId?: string;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

/** Per-request context propagated through async calls (correlation id, actor). */
export const RequestContext = {
  run<T>(store: RequestContextStore, fn: () => T): T {
    return storage.run(store, fn);
  },
  get(): RequestContextStore | undefined {
    return storage.getStore();
  },
  correlationId(): string | undefined {
    return storage.getStore()?.correlationId;
  },
  traceId(): string | undefined {
    return storage.getStore()?.traceId;
  },
};

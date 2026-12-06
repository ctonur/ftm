/**
 * Network timeout for native uploads that have no timeout option: if no progress arrives for `stallMs`, the transfer is aborted
 * (the engine then treats it like a lost connection and resumes). Pure, so it is unit-tested without native code.
 */
export async function withStallWatchdog<T>(
  start: (hooks: { signal: AbortSignal; onProgress: () => void }) => Promise<T>,
  stallMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), stallMs);
  };
  arm();
  try {
    return await start({ signal: controller.signal, onProgress: arm });
  } finally {
    clearTimeout(timer);
  }
}

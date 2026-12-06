/** Counts active Node timers created from now on (to prove the watchdog cleans up after itself). */
export function stallFixture() {
  const before = (process as unknown as { getActiveResourcesInfo(): string[] }).getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  return {
    pending: () => Math.max(0, (process as unknown as { getActiveResourcesInfo(): string[] }).getActiveResourcesInfo().filter((r) => r === 'Timeout').length - before),
  };
}

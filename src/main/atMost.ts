/** Waits for the promise, but no longer than `ms`; what it does goes on. */
export function atMost(promise: Promise<unknown>, ms: number): Promise<void> {
  return Promise.race([promise.then(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, ms))]);
}

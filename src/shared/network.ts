// What the main process's network module (src/main/network.ts) works out without Electron.

/** The value of Chromium's --disable-features with `more`: of two such switches only the last counts. */
export function disabledFeatures(current: string, more: readonly string[]): string {
  return [...new Set([...current.split(','), ...more])].filter(Boolean).join(',');
}

/** Whether there is a header called `name` (in lower case), however it is spelled in `headers`. */
export function hasHeader(headers: Record<string, unknown>, name: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

/** The headers without the one called `name` (in lower case), however it is spelled in `headers`. */
export function withoutHeader<Value>(headers: Record<string, Value>, name: string): Record<string, Value> {
  return Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== name));
}

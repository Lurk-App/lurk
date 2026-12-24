// What the main process's network module (src/main/network.ts) works out without Electron.

/** The value of Chromium's --disable-features with `more`: of two such switches only the last counts. */
export function disabledFeatures(current: string, more: readonly string[]): string {
  return [...new Set([...current.split(','), ...more])].filter(Boolean).join(',');
}

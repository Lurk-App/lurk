// When Lurk empties Chromium's cache by itself: with "Wiedergabeverlauf speichern" off, nothing of what was
// watched stays there. The settings are the real ones, in a folder of their own; the cache is counted here.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  folder: '',
  /** How often the cache was emptied, and what each time resolves or rejects with. */
  cleared: 0,
  clearing: (): Promise<void> => Promise.resolve(),
  ready: true,
}));
vi.mock('electron', () => ({
  app: { getPath: () => electron.folder, isPackaged: true },
  session: {
    get defaultSession() {
      if (!electron.ready) throw new Error('Session can only be received when app is ready');
      return {
        clearCache: () => {
          electron.cleared++;
          return electron.clearing();
        },
      };
    },
  },
}));

const settingsFile = () => path.join(electron.folder, 'settings.json');
const saveHistory = (on: boolean) => ({ privacy: { saveHistory: on } });

/** Lurk's modules as after a start; `history` is what settings.json says, or no file at all. */
async function load(history?: boolean) {
  vi.resetModules();
  if (history !== undefined) writeFileSync(settingsFile(), JSON.stringify(saveHistory(history)));
  const { settingsStore } = await import('../src/main/settingsStore');
  return { settingsStore, ...(await import('../src/main/network')) };
}

async function start(history?: boolean) {
  const lurk = await load(history);
  lurk.followHistorySetting();
  return lurk;
}

beforeEach(() => {
  electron.folder = mkdtempSync(path.join(os.tmpdir(), 'lurk-cache-'));
  electron.cleared = 0;
  electron.clearing = () => Promise.resolve();
  electron.ready = true;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(electron.folder, { recursive: true, force: true });
});

describe("Chromium's cache with the history on", () => {
  it('stays at the start, with every other setting and when Lurk quits', async () => {
    const { settingsStore, settleCache } = await start();
    settingsStore.update({ player: { volume: 0.5 }, privacy: { rememberPosition: false } });
    settingsStore.update(saveHistory(true));
    await settleCache();
    await settingsStore.flush();
    expect(electron.cleared).toBe(0);
  });

  it('is waited for when "Verlauf löschen" still empties it', async () => {
    let finish = () => {};
    electron.clearing = () => new Promise((resolve) => (finish = resolve));
    const { clearCache, settleCache } = await start();
    void clearCache();
    let quit = false;
    const quitting = settleCache().then(() => (quit = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(quit).toBe(false);
    finish();
    await quitting;
    expect(electron.cleared).toBe(1);
  });
});

describe("Chromium's cache with the history off", () => {
  it('is emptied at the start, of what a crash left, and again when Lurk quits', async () => {
    const { settleCache } = await start(false);
    expect(electron.cleared).toBe(1);
    await settleCache();
    expect(electron.cleared).toBe(2);
  });

  it('is emptied when the setting is turned off, and not again by other settings', async () => {
    const { settingsStore, settleCache } = await start(true);
    settingsStore.update(saveHistory(false));
    expect(electron.cleared).toBe(1);
    settingsStore.update({ player: { volume: 0.5 } });
    settingsStore.update(saveHistory(false));
    expect(electron.cleared).toBe(1);
    // A stream that played on has filled it again.
    await settleCache();
    expect(electron.cleared).toBe(2);
    await settingsStore.flush();
  });

  it('is emptied when the setting is turned on again, of what was watched meanwhile', async () => {
    const { settingsStore, settleCache } = await start(false);
    settingsStore.update(saveHistory(true));
    expect(electron.cleared).toBe(2);
    await settleCache();
    expect(electron.cleared).toBe(2);
    await settingsStore.flush();
  });

  it('holds quitting until every emptying is done, also when a later one is done first', async () => {
    const finish: (() => void)[] = [];
    electron.clearing = () => new Promise((resolve) => finish.push(resolve));
    const { settleCache } = await start(false);
    let quit = false;
    const quitting = settleCache().then(() => (quit = true));
    finish[1]!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(quit).toBe(false);
    finish[0]!();
    await quitting;
  });

  it('holds quitting for 3 s at most, whatever becomes of it', async () => {
    electron.clearing = () => new Promise(() => {});
    const { settleCache } = await start(false);
    vi.useFakeTimers();
    let quit = false;
    void settleCache().then(() => (quit = true));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(quit).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(quit).toBe(true);
  });

  it('holds nothing up when it cannot be emptied', async () => {
    electron.clearing = () => Promise.reject(new Error('no network service'));
    const { settleCache } = await start(false);
    await expect(settleCache()).resolves.toBeUndefined();
  });

  it('is left alone by a second Lurk, which quits before it is ready', async () => {
    electron.ready = false;
    const { settingsStore, settleCache } = await load(false);
    const read = vi.spyOn(settingsStore, 'get');
    await expect(settleCache()).resolves.toBeUndefined();
    expect(electron.cleared).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });
});

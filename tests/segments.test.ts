// A video's segments through the main process: the handlers as ipc.ts registers them, in fake time, with
// Electron's fetch answered here.

import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Channel } from '../src/shared/ipc';

type Handler = (event: unknown, ...args: unknown[]) => Promise<{ status: number; data: Uint8Array | null }>;
const electron = vi.hoisted(() => ({ handlers: new Map<string, Handler>(), fetch: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => path.join(os.tmpdir(), 'lurk-no-such-folder'), getPreferredSystemLanguages: () => ['en-US'] },
  BrowserWindow: {},
  dialog: {},
  ipcMain: { handle: (channel: string, handler: Handler) => electron.handlers.set(channel, handler) },
  net: { fetch: electron.fetch },
}));
vi.mock('../src/main/security', () => ({ isTrustedSender: () => true, openExternal: () => undefined }));

const call = (channel: Channel, ...args: unknown[]) => electron.handlers.get(channel)!({}, ...args);
const segment = (request: string) => call(Channel.twitchSegment, 'https://video.ttvnw.net/1.ts', request);

/** Every segment has `bytes`, of which `speed(second)` come each second; an aborted request ends. */
function line(bytes: number, speed: (second: number) => number): void {
  electron.fetch.mockImplementation(async (_url: string, { signal }: { signal: AbortSignal }) => {
    let second = 0;
    let left = bytes;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const timer = setInterval(() => {
          const size = Math.min(left, speed(second++));
          left -= size;
          if (size) controller.enqueue(new Uint8Array(size));
          if (left) return;
          clearInterval(timer);
          controller.close();
        }, 1000);
        signal.addEventListener('abort', () => {
          clearInterval(timer);
          controller.error(signal.reason);
        });
      },
    });
    return new Response(body);
  });
}

/** How a request ends, and after how many seconds. */
async function ending(request: Promise<{ data: Uint8Array | null }>): Promise<{ after: number; what: unknown }> {
  const from = Date.now();
  const end = (what: unknown) => ({ after: Math.round((Date.now() - from) / 1000), what });
  const ended = request.then(
    ({ data }) => end(data?.length ?? null),
    () => end('failed'),
  );
  await vi.advanceTimersByTimeAsync(600_000);
  return ended;
}

beforeAll(async () => {
  const { registerIpc } = await import('../src/main/ipc');
  registerIpc();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  // The system's own keeps real time.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const end = new AbortController();
    setTimeout(() => end.abort(), ms);
    return end.signal;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('ten seconds in 1080p come over a slow line, however long that takes', async () => {
  line(10_000_000, () => 80_000);
  expect(await ending(segment('slow'))).toEqual({ after: 125, what: 10_000_000 });
});

it('a segment that never begins, hardly comes or stops on the way is given up', async () => {
  line(10_000_000, () => 0);
  expect(await ending(segment('silent'))).toEqual({ after: 30, what: 'failed' });
  line(10_000_000, () => 5000);
  expect(await ending(segment('dribbling'))).toEqual({ after: 30, what: 'failed' });
  line(10_000_000, (second) => (second < 40 ? 100_000 : 0));
  expect(await ending(segment('stuck'))).toEqual({ after: 90, what: 'failed' });
});

it('a segment the page gives up ends its own download, and no other', async () => {
  line(10_000_000, () => 80_000);
  const [first, second] = [ending(segment('first')), ending(segment('second'))];
  setTimeout(() => void call(Channel.twitchCancelSegment, 'first'), 20_000);
  expect(await first).toEqual({ after: 20, what: null });
  expect(await second).toEqual({ after: 125, what: 10_000_000 });
});

// The live status of the subscriptions: which answer the statuses come from, when a later one fails.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelStatus } from '@shared/subscriptions';

const twitch = vi.hoisted(() => ({ channelStatuses: vi.fn<(ids: string[]) => Promise<ChannelStatus[]>>() }));
const library = vi.hoisted(() => ({ subscriptions: [] as { id: string }[] }));
vi.mock('electron', () => ({ Notification: { isSupported: () => false } }));
vi.mock('../src/main/i18n', () => ({ menuFormat: () => '' }));
vi.mock('../src/main/settingsStore', () => ({ settingsStore: { get: () => ({ player: {} }) } }));
vi.mock('../src/main/libraryStore', () => ({
  libraryStore: { get: () => library, updateChannels: () => undefined },
}));
vi.mock('../src/main/twitch', () => twitch);

const gronkh: ChannelStatus = {
  ref: { id: '1', login: 'gronkh', displayName: 'Gronkh', profileImageURL: null },
  followers: 1_800_000,
  stream: null,
  lastLiveAt: null,
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  library.subscriptions = [{ id: '1' }];
  twitch.channelStatuses.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('the live status', () => {
  it('keeps the statuses and the time they came when a refresh fails', async () => {
    const { liveMonitor } = await import('../src/main/liveMonitor');
    const refreshAt = async (time: string) => {
      vi.setSystemTime(time);
      await liveMonitor.refresh();
      return liveMonitor.get();
    };
    twitch.channelStatuses.mockRejectedValueOnce(new Error('offline'));
    expect(await refreshAt('2026-12-24T17:58:00.000Z')).toMatchObject({ failed: true, answeredAt: null });

    twitch.channelStatuses.mockResolvedValueOnce([gronkh]);
    const answered = { statuses: { '1': gronkh }, answeredAt: '2026-12-24T18:00:00.000Z' };
    expect(await refreshAt('2026-12-24T18:00:00.000Z')).toMatchObject({ ...answered, failed: false });

    twitch.channelStatuses.mockRejectedValueOnce(new Error('offline'));
    expect(await refreshAt('2026-12-24T18:02:00.000Z')).toMatchObject({
      ...answered,
      failed: true,
      lastRefresh: '2026-12-24T18:02:00.000Z',
    });
  });
});

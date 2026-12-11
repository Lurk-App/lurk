import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channelRefreshSeconds, refreshEvery } from '@shared/channelRefresh';

describe('the channel refresh while a stream plays', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks a minute after the start, then a minute after each answer', async () => {
    const controller = new AbortController();
    const load = vi.fn(async () => 'fresh');
    const apply = vi.fn();
    void refreshEvery({ load, apply, signal: controller.signal });
    expect(channelRefreshSeconds).toBe(60);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith('fresh');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(2);
    controller.abort();
  });

  it('never asks twice at a time: the next minute starts once the answer is in', async () => {
    const controller = new AbortController();
    let answer: (value: string) => void = () => undefined;
    const load = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
    const apply = vi.fn();
    void refreshEvery({ load, apply, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(1);
    // Twitch takes 90 s to answer: no second question meanwhile.
    await vi.advanceTimersByTimeAsync(90_000);
    expect(load).toHaveBeenCalledTimes(1);
    answer('late');
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenCalledWith('late');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(2);
    controller.abort();
  });

  it('ignores a failed question and an unknown channel, and goes on', async () => {
    const controller = new AbortController();
    const answers: (() => Promise<string | null>)[] = [
      () => Promise.reject(new Error('service error')),
      () => Promise.resolve(null),
      () => Promise.resolve('back'),
    ];
    const load = vi.fn(() => answers.shift()!());
    const apply = vi.fn();
    const done = refreshEvery({ load, apply, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(apply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(apply).toHaveBeenCalledExactlyOnceWith('back');
    controller.abort();
    await expect(done).resolves.toBeUndefined();
  });

  it('applies an answer without a stream too', async () => {
    const controller = new AbortController();
    const offline = { ref: 'channel', stream: null };
    const apply = vi.fn();
    void refreshEvery({ load: async () => offline, apply, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(apply).toHaveBeenCalledWith(offline);
    controller.abort();
  });

  it('stops at once when the player leaves, also with no timer left behind', async () => {
    const controller = new AbortController();
    const load = vi.fn(async () => 'fresh');
    const done = refreshEvery({ load, apply: vi.fn(), signal: controller.signal });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await expect(done).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(load).not.toHaveBeenCalled();
  });

  it('drops an answer that arrives after the player left', async () => {
    const controller = new AbortController();
    let answer: (value: string) => void = () => undefined;
    const apply = vi.fn();
    const done = refreshEvery({
      load: () => new Promise<string>((resolve) => (answer = resolve)),
      apply,
      signal: controller.signal,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    controller.abort();
    answer('too late');
    await expect(done).resolves.toBeUndefined();
    expect(apply).not.toHaveBeenCalled();
  });

  it('takes its wait in seconds, like the pre-roll wait', async () => {
    vi.useRealTimers();
    const controller = new AbortController();
    const waits: number[] = [];
    let rounds = 0;
    await refreshEvery({
      load: async () => {
        rounds += 1;
        if (rounds === 2) controller.abort();
        return rounds;
      },
      apply: () => undefined,
      signal: controller.signal,
      sleep: async (seconds) => {
        waits.push(seconds);
      },
    });
    expect(waits).toEqual([60, 60]);
  });
});

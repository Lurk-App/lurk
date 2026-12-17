import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFailure } from '@shared/loadFailure';
import { channelStatuses, gqlQuery } from '../src/main/twitch';

// The main process's Twitch requests, with Electron's fetch stubbed: what Twitch's GraphQL
// interface answers, and what it does not.
const fetch = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>());
vi.mock('electron', () => ({
  net: { fetch },
  app: { getPath: () => '', getPreferredSystemLanguages: () => ['de-AT', 'en-US'] },
}));

/** An answer whose body breaks off while it arrives (a timeout, a dropped connection). */
function brokenOff(error: Error): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"data":'));
      controller.error(error);
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** What the query failed with, as the page reads it (null: no failure, the page says "unanswered"). */
async function failureOf(answer: Response | Error) {
  if (answer instanceof Error) fetch.mockRejectedValueOnce(answer);
  else fetch.mockResolvedValueOnce(answer);
  const error = await gqlQuery('query { tour }', {}).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error, 'the query to fail').not.toBeNull();
  return readFailure(error);
}

describe('a GraphQL query (the macOS app’s TwitchError)', () => {
  beforeEach(() => fetch.mockReset());

  it('hands back the data', async () => {
    fetch.mockResolvedValueOnce(Response.json({ data: { user: { id: '1' } } }));
    await expect(gqlQuery('query { user { id } }', {})).resolves.toEqual({ user: { id: '1' } });
  });

  it('asks in the interface language: the names of genres and of some categories come in it', async () => {
    fetch.mockResolvedValueOnce(Response.json({ data: {} }));
    await gqlQuery('query { games }', {});
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('Accept-Language')).toBe('de');
  });

  it('names Twitch’s status, its message, and an answer it cannot read', async () => {
    expect(await failureOf(new Response('', { status: 502 }))).toEqual({ kind: 'http', code: 502 });
    expect(await failureOf(Response.json({ errors: [{ message: 'service timeout' }] }))).toEqual({
      kind: 'graphQL',
      message: 'service timeout',
    });
    expect(await failureOf(new Response('<html>', { status: 200 }))).toEqual({ kind: 'invalidResponse' });
    expect(await failureOf(Response.json({ data: null }))).toEqual({ kind: 'invalidResponse' });
  });

  it('carries no failure when no answer came: no connection, or the body broke off while it arrived', async () => {
    expect(await failureOf(new TypeError('fetch failed'))).toBeNull();
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    expect(await failureOf(brokenOff(timeout))).toBeNull();
    expect(await failureOf(brokenOff(new Error('net::ERR_CONNECTION_RESET')))).toBeNull();
  });
});

describe('the live status of the subscriptions', () => {
  beforeEach(() => fetch.mockReset());

  it('carries the followers, for the search’s suggestions', async () => {
    const user = { id: '1', login: 'anna', displayName: 'Anna', profileImageURL: null, stream: null };
    const users = [
      { ...user, followers: { totalCount: 1_800_000 } },
      { ...user, id: '2', followers: null },
    ];
    fetch.mockResolvedValueOnce(Response.json({ data: { users } }));
    const statuses = await channelStatuses(['1', '2']);
    expect(statuses.map(({ followers }) => followers)).toEqual([1_800_000, null]);
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain('followers { totalCount }');
  });
});

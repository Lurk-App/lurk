import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFailure } from '@shared/loadFailure';
import { channelStatuses, gqlQuery, search } from '../src/main/twitch';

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

describe('the search, asked in two halves', () => {
  // In braces: Vitest would call a function handed back here (the stub) after the test.
  beforeEach(() => {
    fetch.mockReset();
  });

  const user = { id: '1', login: 'anna', displayName: 'Anna', profileImageURL: null, stream: null, followers: null };
  const game = { id: '7', name: 'Art', displayName: 'Kunst', boxArtURL: null, viewersCount: 3 };
  const channelsAnswer = () => Response.json({ data: { searchFor: { channels: { items: [user] } } } });
  const categoriesAnswer = () => Response.json({ data: { searchCategories: { edges: [{ node: game }] } } });
  // Twitch's refusal since December 2026: status 200, an error and no data.
  const refusal = () =>
    Response.json({
      errors: [{ message: 'failed integrity check', extensions: { code: 'IntegrityCheckFailed' } }],
      data: { searchFor: null },
    });
  const refused = { kind: 'graphQL', message: 'failed integrity check' };

  /** What each half gets: an answer, or no answer at all. */
  function twitchAnswers(channels: () => Response, categories: () => Response) {
    fetch.mockImplementation(async (_url, init) =>
      String(init?.body).includes('searchFor(') ? channels() : categories(),
    );
  }
  const noAnswer = (): Response => {
    throw new TypeError('fetch failed');
  };

  it('answers both halves, and names no failure', async () => {
    twitchAnswers(channelsAnswer, categoriesAnswer);
    const results = await search(' anna ');
    expect(results.channels.map(({ ref }) => ref.login)).toEqual(['anna']);
    expect(results.categories.map(({ displayName }) => displayName)).toEqual(['Kunst']);
    expect(results.failed).toEqual({ channels: null, categories: null });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('takes an empty answer as an answer', async () => {
    twitchAnswers(
      () => Response.json({ data: { searchFor: { channels: { items: [] } } } }),
      () => Response.json({ data: { searchCategories: { edges: [] } } }),
    );
    const nothing = { channels: [], categories: [], failed: { channels: null, categories: null } };
    expect(await search('zzz')).toEqual(nothing);
    fetch.mockClear();
    expect(await search('   ')).toEqual(nothing);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the categories and names the failure when Twitch refuses the channels', async () => {
    twitchAnswers(refusal, categoriesAnswer);
    const results = await search('anna');
    expect(results.channels).toEqual([]);
    expect(results.categories).toHaveLength(1);
    expect(results.failed).toEqual({ channels: refused, categories: null });
  });

  it('keeps the channels and names the failure when the categories get no answer', async () => {
    twitchAnswers(channelsAnswer, noAnswer);
    const results = await search('anna');
    expect(results.channels).toHaveLength(1);
    expect(results.categories).toEqual([]);
    expect(results.failed).toEqual({ channels: null, categories: { kind: 'unanswered' } });
    twitchAnswers(channelsAnswer, () => new Response('', { status: 503 }));
    expect((await search('anna')).failed.categories).toEqual({ kind: 'http', code: 503 });
  });

  it('does not take a missing list for an empty one', async () => {
    const invalid = { kind: 'invalidResponse' };
    // An error that says nothing leaves only the missing list.
    const errors = [{ extensions: { code: 'IntegrityCheckFailed' } }];
    for (const body of [
      { data: { searchFor: null } },
      { errors, data: { searchFor: null } },
      { data: { searchFor: { channels: null } } },
      { data: { searchFor: { channels: { items: null } } } },
    ]) {
      twitchAnswers(() => Response.json(body), categoriesAnswer);
      expect((await search('anna')).failed).toEqual({ channels: invalid, categories: null });
    }
    for (const searchCategories of [null, { edges: null }]) {
      twitchAnswers(channelsAnswer, () => Response.json({ data: { searchCategories } }));
      expect((await search('anna')).failed).toEqual({ channels: null, categories: invalid });
    }
  });

  it('fails when neither half was answered, with what Twitch said, about the channels first', async () => {
    const failed = () =>
      search('anna').then(
        () => 'answered',
        (reason: unknown) => readFailure(reason),
      );
    const unavailable = () => new Response('', { status: 503 });
    twitchAnswers(refusal, noAnswer);
    expect(await failed()).toEqual(refused);
    twitchAnswers(refusal, unavailable);
    expect(await failed()).toEqual(refused);
    // Twitch can be reached, although the channels' request got nothing.
    twitchAnswers(noAnswer, unavailable);
    expect(await failed()).toEqual({ kind: 'http', code: 503 });
    twitchAnswers(noAnswer, noAnswer);
    await expect(search('anna')).rejects.toThrow('fetch failed');
    expect(await failed()).toBeNull();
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

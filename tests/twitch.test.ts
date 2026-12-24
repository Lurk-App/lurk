import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFailure } from '@shared/loadFailure';
import { channel, channelStatuses, gqlQuery, search } from '../src/main/twitch';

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
    // An error that says nothing is one all the same: the null beside it is no answer.
    const errors = [{ extensions: { code: 'SomethingElse' } }];
    expect(await failureOf(Response.json({ errors, data: { user: null } }))).toEqual({ kind: 'invalidResponse' });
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
  const channelsAnswer = () => Response.json({ data: { user } });
  const categoriesAnswer = () => Response.json({ data: { searchCategories: { edges: [{ node: game }] } } });
  // How Twitch says no: status 200, an error and no data.
  const refusal = () => Response.json({ errors: [{ message: 'service error' }], data: { user: null } });
  const refused = { kind: 'graphQL', message: 'service error' };

  /** What each half gets: an answer, or no answer at all. */
  function twitchAnswers(channels: () => Response, categories: () => Response) {
    fetch.mockImplementation(async (_url, init) =>
      String(init?.body).includes('user(login:') ? channels() : categories(),
    );
  }
  /** What Twitch was asked since the last look: the variables of each request. */
  function asked(): unknown[] {
    const variables = fetch.mock.calls.map(
      ([, init]) => (JSON.parse(String(init?.body)) as { variables: unknown }).variables,
    );
    fetch.mockClear();
    return variables;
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

  it('asks for the channel by its exact name: without one "@", in lower case, however short', async () => {
    twitchAnswers(channelsAnswer, categoriesAnswer);
    for (const [term, login] of [
      ['anna', 'anna'],
      [' Anna ', 'anna'],
      ['@Anna', 'anna'],
      ['ANNA_99', 'anna_99'],
      ['a', 'a'],
      ['x'.repeat(25), 'x'.repeat(25)],
    ] as const) {
      expect((await search(term)).channels).toHaveLength(1);
      expect(asked()).toEqual([{ login }, { q: term.trim() }]);
    }
  });

  it('does not ask for a name no channel can have, and guesses none', async () => {
    twitchAnswers(channelsAnswer, categoriesAnswer);
    const names = ['anna banana', '@', '@@anna', '@ anna', 'anna!', 'änna', 'twitch.tv/anna', 'x'.repeat(26)];
    for (const term of names) {
      const results = await search(term);
      expect(results.channels).toEqual([]);
      expect(results.categories).toHaveLength(1);
      expect(results.failed).toEqual({ channels: null, categories: null });
      expect(asked()).toEqual([{ q: term }]);
    }
    // Then the categories alone can fail, and the channels are still answered: there is none.
    twitchAnswers(channelsAnswer, () => {
      throw new TypeError('fetch failed');
    });
    expect((await search('anna banana')).failed).toEqual({ channels: null, categories: { kind: 'unanswered' } });
  });

  it('takes an empty answer as an answer', async () => {
    twitchAnswers(
      () => Response.json({ data: { user: null } }),
      () => Response.json({ data: { searchCategories: { edges: [] } } }),
    );
    const nothing = { channels: [], categories: [], failed: { channels: null, categories: null } };
    expect(await search('zzz')).toEqual(nothing);
    fetch.mockClear();
    expect(await search('   ')).toEqual(nothing);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the categories and names the failure when Twitch fails the channel', async () => {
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

  it('does not take a missing answer for "there is none"', async () => {
    const invalid = { kind: 'invalidResponse' };
    twitchAnswers(() => Response.json({ data: {} }), categoriesAnswer);
    expect((await search('anna')).failed).toEqual({ channels: invalid, categories: null });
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

describe('a channel’s page', () => {
  beforeEach(() => {
    fetch.mockReset();
  });

  it('hands back the channel, and knows one that is not there from an answer that is missing', async () => {
    const game = { id: '7', name: 'Art', displayName: 'Kunst' };
    const user = {
      id: '1',
      login: 'anna',
      displayName: 'Anna',
      profileImageURL: 'https://example.com/a.png',
      followers: { totalCount: 5 },
      stream: {
        id: 's',
        title: 'Tour',
        viewersCount: 3,
        createdAt: '2026-12-24T10:00:00Z',
        previewImageURL: null,
        game,
      },
      description: ' Hello ',
      lastBroadcast: { startedAt: '2026-12-24T10:00:00Z', title: 'Tour', game: null },
    };
    fetch.mockResolvedValueOnce(Response.json({ data: { user } }));
    expect(await channel('Anna')).toEqual({
      ref: { id: '1', login: 'anna', displayName: 'Anna', profileImageURL: 'https://example.com/a.png' },
      followers: 5,
      description: 'Hello',
      stream: {
        id: 's',
        title: 'Tour',
        viewersCount: 3,
        game,
        startedAt: '2026-12-24T10:00:00Z',
        previewImageURL: null,
      },
      lastBroadcast: { startedAt: '2026-12-24T10:00:00Z', title: 'Tour', game: null },
    });
    expect(String(fetch.mock.calls[0]?.[1]?.body)).toContain('"variables":{"login":"anna"}');

    fetch.mockResolvedValueOnce(Response.json({ data: { user: null } }));
    expect(await channel('anna')).toBeNull();
    fetch.mockResolvedValueOnce(Response.json({ data: {} }));
    const failure = await channel('anna').then(
      () => null,
      (reason: unknown) => readFailure(reason),
    );
    expect(failure).toEqual({ kind: 'invalidResponse' });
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

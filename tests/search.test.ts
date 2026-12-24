import { describe, expect, it } from 'vitest';
import { isLogin, parseTwitchLink, twitchUrl } from '@shared/links';
import { normalizeLibrary } from '@shared/library';
import type { ChannelInfo, Game, SearchResults } from '@shared/models';
import {
  asksTwitch,
  buildSuggestions,
  channelName,
  channelScore,
  emptySearchContext,
  failedSearch,
  highlightedRow,
  moveHighlight,
  nextNotice,
  noneCalled,
  resultChannels,
  searchContext,
  searchNotice,
  searchRetryMs,
  type KeptAnswer,
  type SearchContext,
  type Suggestion,
} from '@shared/search';
import { applyPatch, defaultSettings, normalizeSettings } from '@shared/settings';
import { emptyLiveState, type ChannelStatus, type LiveState } from '@shared/subscriptions';

function channel(login: string, options: { viewers?: number; followers?: number; id?: string } = {}): ChannelInfo {
  return {
    ref: { id: options.id ?? login, login, displayName: login, profileImageURL: null },
    followers: options.followers ?? null,
    stream:
      options.viewers === undefined
        ? null
        : { id: `s-${login}`, title: 'Live', viewersCount: options.viewers, game: null },
  };
}

/** Twitch's whole answer, come at `at`: later than every live status here, unless a test says so. */
const answered = (channels: ChannelInfo[], categories: Game[] = [], at = Infinity): KeptAnswer => ({
  results: { channels, categories, failed: { channels: null, categories: null } },
  at,
});

describe('twitch.tv links', () => {
  it('recognises channels, videos and clips like the macOS app', () => {
    expect(parseTwitchLink('https://www.twitch.tv/GronkhTV')).toEqual({ kind: 'channel', login: 'gronkhtv' });
    expect(parseTwitchLink('twitch.tv/gronkh')).toEqual({ kind: 'channel', login: 'gronkh' });
    expect(parseTwitchLink('https://www.twitch.tv/videos/123456')).toEqual({ kind: 'vod', id: '123456' });
    expect(parseTwitchLink('https://www.twitch.tv/gronkh/video/987')).toEqual({ kind: 'vod', id: '987' });
    expect(parseTwitchLink('https://clips.twitch.tv/FunnySlug')).toEqual({ kind: 'clip', slug: 'FunnySlug' });
    expect(parseTwitchLink('https://clips.twitch.tv/embed?clip=Embedded')).toEqual({ kind: 'clip', slug: 'Embedded' });
    expect(parseTwitchLink('https://www.twitch.tv/gronkh/clip/Other')).toEqual({ kind: 'clip', slug: 'Other' });
  });

  it('ignores pages that are not channels and other hosts', () => {
    expect(parseTwitchLink('https://www.twitch.tv/directory/category/minecraft')).toBeNull();
    expect(parseTwitchLink('https://www.twitch.tv/settings')).toBeNull();
    expect(parseTwitchLink('https://twitch.tv.evil.example/gronkh')).toBeNull();
    expect(parseTwitchLink('gronkh')).toBeNull();
    expect(parseTwitchLink('https://www.twitch.tv/')).toBeNull();
  });

  it('knows the names a channel can have, the same in a link and typed', () => {
    for (const name of ['a', 'gro', 'gronkh_tv', '99', 'x'.repeat(25)]) {
      expect(isLogin(name)).toBe(true);
      expect(parseTwitchLink(`twitch.tv/${name}`)).toEqual({ kind: 'channel', login: name });
    }
    for (const name of ['', 'Gronkh', 'just chatting', 'gronkh!', 'x'.repeat(26), 'grönkh', 'gronkh\n'])
      expect(isLogin(name)).toBe(false);
    expect(channelName(' @GronkhTV ')).toBe('gronkhtv');
    expect(channelName('@@gronkh')).toBe('@gronkh');
    expect(channelName('Just Chatting')).toBe('just chatting');
    expect(channelName('@')).toBe('');
  });

  it('builds the twitch.tv address back', () => {
    expect(twitchUrl({ kind: 'channel', login: 'gronkh' })).toBe('https://www.twitch.tv/gronkh');
    expect(twitchUrl({ kind: 'vod', id: '1' })).toBe('https://www.twitch.tv/videos/1');
  });
});

describe('suggestions', () => {
  it('orders exact match first, then live and popular channels', () => {
    const answer = answered(
      [
        channel('gronkhtv', { viewers: 1447, followers: 500_000 }),
        channel('gronky', { followers: 88_490 }),
        channel('gronkh', { followers: 1_800_000 }),
      ],
      [{ id: '1', name: 'Gronk', displayName: 'Gronk', boxArtURL: null, viewersCount: 10 }],
    );
    const list = buildSuggestions('gronkh', answer);
    expect(list.map((s) => s.kind)).toEqual(['channel', 'channel', 'channel', 'category', 'all']);
    expect(list[0]?.kind === 'channel' && list[0].channel.ref.login).toBe('gronkh');
    expect(list[1]?.kind === 'channel' && list[1].channel.ref.login).toBe('gronkhtv');
    expect(list.at(-1)).toMatchObject({ kind: 'all', term: 'gronkh' });
  });

  it('puts subscribed channels ahead and shows them before Twitch answers', () => {
    const subscribed = channel('gronky', { id: 'sub' });
    const context: SearchContext = {
      subscriptions: [subscribed],
      isSubscribed: (id) => id === 'sub',
      watchSeconds: () => 0,
      statusAt: () => null,
    };
    const early = buildSuggestions('gron', undefined, context);
    expect(early.map((s) => s.kind)).toEqual(['channel', 'all']);
    expect(early[0]).toMatchObject({ kind: 'channel', subscribed: true });
    expect(channelScore(subscribed, 'gron', context)).toBeGreaterThan(
      channelScore(subscribed, 'gron', emptySearchContext),
    );
  });

  it('offers a pasted link first and no "all results" then', () => {
    const list = buildSuggestions('https://www.twitch.tv/gronkh', answered([]));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'link', link: { kind: 'channel', login: 'gronkh' } });
  });

  it('keeps at most six channels and three categories', () => {
    const many = Array.from({ length: 10 }, (_, i) => channel(`abc${i}`));
    const games = Array.from({ length: 5 }, (_, i) => ({
      id: `${i}`,
      name: 'g',
      displayName: 'g',
      boxArtURL: null,
      viewersCount: null,
    }));
    const list = buildSuggestions('abc', answered(many, games));
    expect(list.filter((s) => s.kind === 'channel')).toHaveLength(6);
    expect(list.filter((s) => s.kind === 'category')).toHaveLength(3);
    expect(buildSuggestions('   ', undefined)).toEqual([]);
  });

  it('moves the highlight with wrap-around', () => {
    expect(moveHighlight(null, 1, 3)).toBe(0);
    expect(moveHighlight(null, -1, 3)).toBe(2);
    expect(moveHighlight(2, 1, 3)).toBe(0);
    expect(moveHighlight(0, -1, 3)).toBe(2);
    expect(moveHighlight(null, 1, 0)).toBeNull();
  });
});

/** A library with these subscriptions (id = login here) and watch times. */
function libraryOf(subscriptions: [id: string, login: string][], watchTime: Record<string, number> = {}) {
  return normalizeLibrary({
    subscriptions: subscriptions.map(([id, login]) => ({ id, login, displayName: login.toUpperCase() })),
    watchTime,
  });
}

/** The live status's answer about a channel: offline without `viewers`. */
function status(id: string, login: string, followers: number | null, viewers?: number): ChannelStatus {
  const ref = { id, login, displayName: login, profileImageURL: 'https://example.com/a.png' };
  return {
    ref,
    followers,
    stream:
      viewers === undefined
        ? null
        : {
            id: `s${id}`,
            title: 'Live',
            viewersCount: viewers,
            startedAt: null,
            previewImageURL: null,
            game: null,
            broadcaster: ref,
          },
    lastLiveAt: null,
  };
}

const liveOf = (...statuses: ChannelStatus[]): LiveState => ({
  ...emptyLiveState,
  statuses: Object.fromEntries(statuses.map((entry) => [entry.ref.id, entry])),
});

const logins = (list: Suggestion[]) => list.flatMap((s) => (s.kind === 'channel' ? [s.channel.ref.login] : []));

describe('suggestions that know the subscriptions', () => {
  const library = libraryOf([
    ['1', 'gronkh'],
    ['2', 'gronky'],
    ['3', 'other'],
  ]);

  it('lists a subscription before Twitch answers, with its followers and its stream', () => {
    const context = searchContext(library, liveOf(status('1', 'gronkh', 1_800_000, 900), status('2', 'gronky', 5)));
    const list = buildSuggestions('GRON', undefined, context);
    expect(list.map((s) => s.kind)).toEqual(['channel', 'channel', 'all']);
    expect(list[0]).toMatchObject({
      subscribed: true,
      channel: { ref: { login: 'gronkh' }, followers: 1_800_000, stream: { viewersCount: 900 } },
    });
    expect(list[1]).toMatchObject({ subscribed: true, channel: { followers: 5, stream: null } });
  });

  it('knows a subscription without a live status by its stored name only', () => {
    const context = searchContext(library, null);
    expect(buildSuggestions('other', undefined, context)[0]).toEqual({
      kind: 'channel',
      id: 'c-3',
      subscribed: true,
      channel: {
        ref: { id: '3', login: 'other', displayName: 'OTHER', profileImageURL: null },
        followers: null,
        stream: null,
      },
    });
    expect(searchContext(null, null)).toBe(emptySearchContext);
  });

  it('takes Twitch’s newer answer for a subscription and keeps its heart', () => {
    const context = searchContext(library, liveOf(status('1', 'gronkh', 10)));
    const answer = answered([channel('gronkh', { id: '1', viewers: 7, followers: 11 })]);
    const list = buildSuggestions('gronkh', answer, context);
    expect(list.filter((s) => s.kind === 'channel')).toHaveLength(1);
    expect(list[0]).toMatchObject({ subscribed: true, channel: { followers: 11, stream: { viewersCount: 7 } } });
  });

  it('takes the newer word on a subscription that Twitch also found: its answer or the live status', () => {
    const at = Date.parse('2026-12-24T12:00:00Z');
    const live = (answeredAt: string, failedAt?: string): LiveState => ({
      ...liveOf(status('1', 'gronkh', 12, 900)),
      lastRefresh: failedAt ?? answeredAt,
      answeredAt,
      failed: failedAt !== undefined,
    });
    const viewers = (state: LiveState | null) => {
      const answer = answered([channel('gronkh', { id: '1', viewers: 7, followers: 11 })], [], at);
      const list = buildSuggestions('gronkh', answer, searchContext(library, state));
      expect(list.map((s) => s.kind)).toEqual(['channel', 'all']);
      return list[0]?.kind === 'channel' ? list[0].channel.stream?.viewersCount : undefined;
    };
    expect(viewers(live('2026-12-24T11:59:00Z'))).toBe(7);
    // The answer is kept for its term; two minutes later the live status knows more.
    expect(viewers(live('2026-12-24T12:02:00Z'))).toBe(900);
    // A refresh that fails later leaves the statuses as old as they are: newer than the answer, or older.
    expect(viewers(live('2026-12-24T12:02:00Z', '2026-12-24T12:04:00Z'))).toBe(900);
    expect(viewers(live('2026-12-24T11:59:00Z', '2026-12-24T12:01:00Z'))).toBe(7);
    // Twitch has not told the live status of this channel, or of none.
    const later = '2026-12-24T12:02:00Z';
    expect(viewers({ ...emptyLiveState, lastRefresh: later, answeredAt: later })).toBe(7);
    expect(viewers(null)).toBe(7);
  });

  it('finds the subscriptions by "@name" too, and none by the "@" alone', () => {
    const context = searchContext(library, null);
    expect(logins(buildSuggestions('@Gronk', undefined, context))).toEqual(['gronkh', 'gronky']);
    expect(buildSuggestions('@', undefined, context).map((s) => s.kind)).toEqual(['all']);
    // Typed with the "@", the exact name counts as one all the same.
    const answer = answered([channel('gron', { id: '7', followers: 20 })]);
    expect(logins(buildSuggestions('@Gron', answer, context))).toEqual(
      logins(buildSuggestions('gron', answer, context)),
    );
  });

  it('orders by watch time, also for a channel that is not subscribed', () => {
    const watched = libraryOf(
      [
        ['1', 'lurka'],
        ['2', 'lurkb'],
      ],
      { '2': 36_000, '9': 36_000 },
    );
    const context = searchContext(watched, null);
    expect(logins(buildSuggestions('lurk', undefined, context))).toEqual(['lurkb', 'lurka']);
    const answer = answered([channel('lurkc', { id: '8' }), channel('lurkd', { id: '9' })]);
    expect(logins(buildSuggestions('lurk', answer, context))).toEqual(['lurkb', 'lurka', 'lurkd', 'lurkc']);
  });

  it('keeps at most six channels, the subscriptions among them', () => {
    const many = libraryOf(Array.from({ length: 5 }, (_, i): [string, string] => [`${i + 1}`, `abc${i}`]));
    const answer = answered(
      Array.from({ length: 10 }, (_, i) => channel(`abcx${i}`, { id: `${100 + i}`, followers: 10 })),
    );
    const list = buildSuggestions('abc', answer, searchContext(many, null)).filter((s) => s.kind === 'channel');
    expect(list.map((s) => s.kind === 'channel' && s.subscribed)).toEqual([true, true, true, true, true, false]);
  });

  it('keeps the subscriptions above an unknown channel that is called like the beginning typed', () => {
    const gro = (options: { viewers?: number; followers: number }) =>
      answered([channel('gro', { id: '7', ...options })]);
    // With their live status, and before Twitch has told it (the start, or no connection).
    const known = searchContext(library, liveOf(status('1', 'gronkh', 1_800_000), status('2', 'gronky', 5_000)));
    expect(logins(buildSuggestions('gro', gro({ followers: 1_000 }), known))).toEqual(['gronkh', 'gronky', 'gro']);
    const unknown = searchContext(library, null);
    expect(logins(buildSuggestions('gro', gro({ followers: 1_000 }), unknown))).toEqual(['gronkh', 'gronky', 'gro']);
    // Also when the unknown channel is live and Gronkh is not.
    expect(logins(buildSuggestions('gro', gro({ viewers: 20, followers: 1_000 }), known))[0]).toBe('gronkh');
  });

  it('puts a channel typed out in full at the top, also when it is not subscribed', () => {
    type Subscribed = [id: string, login: string, followers: number];
    const fan: Subscribed = ['1', 'gronkh_fan', 50];
    const holder: Subscribed = ['2', 'ichbingronkh', 100_000];
    const context = (...subscribed: Subscribed[]) =>
      searchContext(
        libraryOf(subscribed.map(([id, login]) => [id, login])),
        liveOf(...subscribed.map((entry) => status(...entry))),
      );
    const gronkh = (followers: number) => answered([channel('gronkh', { id: '7', followers })]);
    // Above a small subscription that begins alike …
    const list = buildSuggestions('gronkh', gronkh(1_800_000), context(fan, holder));
    expect(logins(list)).toEqual(['gronkh', 'gronkh_fan', 'ichbingronkh']);
    // … and, small itself, above an offline one that only holds the name.
    expect(logins(buildSuggestions('gronkh', gronkh(200), context(holder)))).toEqual(['gronkh', 'ichbingronkh']);
  });

  it('puts the subscription typed out in full above every other, however near that one is', () => {
    const both = (watchTime: Record<string, number>) =>
      libraryOf(
        [
          ['1', 'gronkh'],
          ['2', 'gronkhtv'],
        ],
        watchTime,
      );
    const offline = status('1', 'gronkh', 1_800_000);
    for (const [viewers, watched] of [
      [1_447, 0],
      [10_000, 0],
      [1_447, 3_600],
      [10_000, 360_000],
    ] as const) {
      const context = searchContext(both({ '2': watched }), liveOf(offline, status('2', 'gronkhtv', 500_000, viewers)));
      for (const answer of [undefined, answered([channel('gronkh', { id: '1', followers: 1_800_000 })])])
        expect(logins(buildSuggestions('gronkh', answer, context))).toEqual(['gronkh', 'gronkhtv']);
    }
    // Also a small one that is offline, beside a larger one that is live.
    const small = searchContext(
      libraryOf([
        ['1', 'anna'],
        ['2', 'annabelle'],
      ]),
      liveOf(status('1', 'anna', 2_000), status('2', 'annabelle', 20_000, 300)),
    );
    expect(logins(buildSuggestions('anna', undefined, small))).toEqual(['anna', 'annabelle']);
  });

  it('never cuts off the channel called exactly so', () => {
    const many = searchContext(
      libraryOf(Array.from({ length: 9 }, (_, i): [string, string] => [`${i + 1}`, `gronkh${i}`])),
      liveOf(...Array.from({ length: 9 }, (_, i) => status(`${i + 1}`, `gronkh${i}`, 1_000_000, 10_000))),
    );
    const list = logins(buildSuggestions('gronkh', answered([channel('gronkh', { id: '99', followers: 5 })]), many));
    expect(list).toHaveLength(6);
    expect(list.at(-1)).toBe('gronkh');
    expect(new Set(list).size).toBe(6);
  });

  it('keeps the highlight on the suggestion when the list re-orders, and drops it with the suggestion', () => {
    const early = buildSuggestions('gron', undefined, searchContext(library, liveOf(status('2', 'gronky', 5, 900))));
    expect(logins(early)).toEqual(['gronky', 'gronkh']);
    const marked = early[0]!.id;
    expect(highlightedRow(early, marked)).toBe(0);
    // Twitch answers: gronky has gone offline and gronkh is live, so the two change places.
    const answer = answered([
      channel('gronkh', { id: '1', viewers: 1447, followers: 1_800_000 }),
      channel('gronky', { id: '2' }),
    ]);
    const late = buildSuggestions('gron', answer, searchContext(library, null));
    expect(logins(late)).toEqual(['gronkh', 'gronky']);
    expect(highlightedRow(late, marked)).toBe(1);
    // Unsubscribed elsewhere meanwhile, and Twitch does not list it.
    const gone = buildSuggestions('gron', undefined, searchContext(libraryOf([['1', 'gronkh']]), null));
    expect(highlightedRow(gone, marked)).toBeNull();
    expect(highlightedRow(gone, null)).toBeNull();
  });
});

describe('the channels of "Alle Ergebnisse"', () => {
  const names = (list: ChannelInfo[]) => list.map(({ ref }) => ref.login);

  it('are the found one first, then the subscriptions that hold the term: live, then by followers', () => {
    const library = libraryOf([
      ['1', 'gronkhtv'],
      ['2', 'gronky'],
      ['3', 'ichbingronkh'],
      ['4', 'other'],
    ]);
    const live = liveOf(
      status('1', 'gronkhtv', 500_000),
      status('2', 'gronky', 5),
      status('3', 'ichbingronkh', 9, 40),
      status('4', 'other', 9, 40),
    );
    const context = searchContext(library, live);
    const found = answered([channel('gronk', { id: '7', followers: 1 })]);
    for (const term of ['gronk', ' @Gronk '])
      expect(names(resultChannels(term, found, context))).toEqual(['gronk', 'ichbingronkh', 'gronkhtv', 'gronky']);
    // Before Twitch answers, and when it does not.
    const subscribed = ['ichbingronkh', 'gronkhtv', 'gronky'];
    expect(names(resultChannels('gronk', undefined, context))).toEqual(subscribed);
    const refusal = { results: failedSearch({ kind: 'http', code: 503 }), at: 0 };
    expect(names(resultChannels('gronk', refusal, context))).toEqual(subscribed);
    // A subscription that is the found channel stands there once, and first.
    const both = answered([channel('gronky', { id: '2', followers: 5 })]);
    expect(names(resultChannels('gronky', both, context))).toEqual(['gronky']);
  });

  it('are never fewer than the suggestions show', () => {
    const many = libraryOf(Array.from({ length: 30 }, (_, i): [string, string] => [`${i + 1}`, `lurk${i}`]));
    const context = searchContext(many, null);
    for (const answer of [undefined, answered([]), answered([channel('lurk', { id: '99' })])]) {
      const page = names(resultChannels('lurk', answer, context));
      expect(page).toHaveLength(30 + (answer?.results.channels.length ?? 0));
      expect(page).toEqual(expect.arrayContaining(logins(buildSuggestions('lurk', answer, context))));
    }
  });
});

describe('a search that Twitch did not answer in full', () => {
  const refused = { kind: 'graphQL', message: 'refused' } as const;
  const answer = (failed: Partial<SearchResults['failed']>): SearchResults => ({
    channels: [],
    categories: [{ id: '7', name: 'Lurking', displayName: 'Lurking', boxArtURL: null, viewersCount: 3 }],
    failed: { channels: null, categories: null, ...failed },
  });

  it('asks once for a term Twitch answered, also when it found nothing', () => {
    expect(asksTwitch(undefined, 0)).toBe(true);
    const nothing = { ...answer({}), categories: [] };
    for (const results of [answer({}), nothing]) {
      expect(asksTwitch({ results, at: 1_000 }, 1_000)).toBe(false);
      expect(asksTwitch({ results, at: 1_000 }, 1_000 + 100 * searchRetryMs)).toBe(false);
    }
  });

  it('asks again after an answer that lacks a half, or both, but not at once', () => {
    const kept = [answer({ channels: refused }), answer({ categories: { kind: 'unanswered' } }), failedSearch(refused)];
    for (const results of kept) {
      expect(asksTwitch({ results, at: 1_000 }, 1_000)).toBe(false);
      expect(asksTwitch({ results, at: 1_000 }, 999 + searchRetryMs)).toBe(false);
      expect(asksTwitch({ results, at: 1_000 }, 1_000 + searchRetryMs)).toBe(true);
    }
    // Longer than somebody corrects the term at the keyboard.
    expect(searchRetryMs).toBeGreaterThanOrEqual(10_000);
  });

  const unanswered = { kind: 'unanswered' } as const;

  it('tells no connection from an answer that Twitch owes, and that from a name no channel has', () => {
    const notice = (results: SearchResults, query = 'lurk') => searchNotice(query, results, results.channels);
    // Refused, or a failure of Twitch's.
    expect(notice(answer({ channels: refused }))).toBe('channels');
    expect(notice(answer({ channels: { kind: 'http', code: 503 } }))).toBe('channels');
    expect(notice(failedSearch(refused))).toBe('channels');
    // One half timed out while the other was answered: the connection is there.
    expect(notice(answer({ channels: unanswered }))).toBe('channels');
    expect(notice(answer({ channels: unanswered, categories: refused }))).toBe('channels');
    // Nothing came at all, also when the categories alone were asked for.
    expect(notice(failedSearch(unanswered))).toBe('connection');
    expect(notice(answer({ categories: unanswered }), 'just chatting')).toBe('connection');
    // Answered: there is such a channel, or there is none.
    expect(notice({ ...answer({}), channels: [channel('lurk')] }, '@Lurk')).toBeNull();
    for (const query of ['lurk', 'just chatting', '@']) expect(notice(answer({}), query)).toBe('unknown');
    expect(notice(answer({ categories: unanswered }))).toBe('unknown');
    expect(notice(answer({ categories: refused }), 'just chatting')).toBe('unknown');
  });

  it('does not say that no channel is called so while a subscription of that name is listed', () => {
    // Twitch names no banned channel; a name in another script is not the one in the address.
    const banned = channel('lurk');
    const translated = { ...channel('nihon'), ref: { ...channel('nihon').ref, displayName: '日本' } };
    expect(noneCalled('Lurk', answer({}), [channel('lurkanna'), banned])).toBe(false);
    expect(noneCalled('日本', answer({}), [translated])).toBe(false);
    expect(noneCalled('lurk', answer({}), [channel('lurkanna')])).toBe(true);
    // Not answered: nobody knows.
    expect(noneCalled('lurk', answer({ channels: refused }), [])).toBe(false);
  });

  it('keeps the line while the next term is asked for, until a channel is found or the field is empty', () => {
    const [refusal, silence] = [answer({ channels: refused }), failedSearch(unanswered)];
    // The first term: nothing is claimed before Twitch has answered.
    expect(nextNotice(null, 'l', undefined, [])).toBeNull();
    expect(nextNotice(null, 'l', refusal, [])).toBe('channels');
    expect(nextNotice('channels', 'lu', undefined, [])).toBe('channels');
    expect(nextNotice('channels', 'lu', silence, [])).toBe('connection');
    expect(nextNotice('connection', 'lur', undefined, [])).toBe('connection');
    expect(nextNotice('connection', 'lur', answer({}), [])).toBe('unknown');
    // The same line for the next letter, above it a subscription that begins so.
    expect(nextNotice('unknown', 'lurk', undefined, [channel('lurkanna')])).toBe('unknown');
    expect(nextNotice('unknown', 'lurk', { ...answer({}), channels: [channel('lurk')] }, [channel('lurk')])).toBeNull();
    // A subscription called exactly so is there before Twitch answers.
    expect(nextNotice('unknown', 'lurkanna', undefined, [channel('lurkanna')])).toBeNull();
    expect(nextNotice(null, 'lurka', undefined, [])).toBeNull();
    // Emptied: the next search begins without it.
    for (const standing of ['channels', 'unknown'] as const) expect(nextNotice(standing, '', undefined, [])).toBeNull();
  });

  it('keeps the subscriptions and the categories, and adds no row the arrow keys could reach', () => {
    const context = searchContext(libraryOf([['1', 'lurkanna']]), null);
    const kinds = (results: SearchResults) =>
      buildSuggestions('lurk', { results, at: 1_000 }, context).map((s) => s.kind);
    expect(kinds(answer({ channels: refused }))).toEqual(['channel', 'category', 'all']);
    expect(kinds(failedSearch(refused))).toEqual(['channel', 'all']);
    expect(failedSearch(refused).failed).toEqual({ channels: refused, categories: refused });
  });
});

describe('settings', () => {
  it('falls back to the defaults for missing or broken values', () => {
    expect(normalizeSettings(undefined)).toEqual(defaultSettings);
    expect(normalizeSettings({ appearance: { mode: 'sepia', tone: 'neutral', accent: 'gold' } })).toEqual({
      appearance: { mode: 'dark', tone: 'neutral', accent: 'violet' },
      player: defaultSettings.player,
      browse: defaultSettings.browse,
      privacy: defaultSettings.privacy,
      blocker: defaultSettings.blocker,
    });
    // The ad blocker is on unless it was switched off.
    expect(normalizeSettings({ blocker: { enabled: 'no' } }).blocker.enabled).toBe(true);
    expect(applyPatch(defaultSettings, { blocker: { enabled: false } }).blocker.enabled).toBe(false);
  });

  it('applies valid changes and ignores invalid ones', () => {
    const light = applyPatch(defaultSettings, { appearance: { mode: 'light', accent: '#ffe066' } });
    expect(light.appearance).toEqual({ mode: 'light', tone: 'graphite', accent: '#FFE066' });
    expect(applyPatch(light, { appearance: { tone: 'beige' } })).toEqual(light);
    expect(applyPatch(light, { other: 1 })).toBe(light);
  });
});

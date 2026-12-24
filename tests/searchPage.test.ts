// "Alle Ergebnisse" as it is drawn: what stands there while Twitch is asked, when it does not answer,
// and what is counted.

import i18next from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initReactI18next } from 'react-i18next';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryState } from '@shared/library';
import { normalizeLibrary } from '@shared/library';
import type { LoadFailure } from '@shared/loadFailure';
import type { ChannelInfo, SearchResults } from '@shared/models';
import type { KeptAnswer } from '@shared/search';
import { emptyLiveState, type LiveState } from '@shared/subscriptions';
import type { Loader } from '../src/renderer/src/components/useLoader';
import { SearchPage } from '../src/renderer/src/browse/SearchPage';
import { resources } from '../src/renderer/src/i18n';

const known = vi.hoisted(() => ({
  library: null as LibraryState | null,
  live: null as LiveState | null,
  loader: null as Loader<KeptAnswer> | null,
}));
vi.mock('../src/renderer/src/useLibrary', () => ({ useLibrary: () => known.library, useLive: () => known.live }));
vi.mock('../src/renderer/src/components/useLoader', () => ({ useLoader: () => known.loader }));

const connectionFailed = resources.de.common.connectionFailed;
const text = resources.de.browse.search;
const at = Date.parse('2026-12-24T12:00:00Z');

/** Where the page's request stands: out, answered, or failed – with what Twitch said, or with nothing. */
const loading: Loader<KeptAnswer> = {
  items: [],
  loading: true,
  loaded: false,
  error: null,
  failure: null,
  reload: () => {},
};
const answered = (results: Partial<SearchResults>): Loader<KeptAnswer> => ({
  ...loading,
  loading: false,
  loaded: true,
  items: [{ results: { channels: [], categories: [], failed: { channels: null, categories: null }, ...results }, at }],
});
const failed = (failure: LoadFailure | null): Loader<KeptAnswer> => ({
  ...loading,
  loading: false,
  loaded: true,
  error: connectionFailed,
  failure,
});
const refused: LoadFailure = { kind: 'http', code: 503 };

const channel = (id: string, login: string, viewers?: number): ChannelInfo => ({
  ref: { id, login, displayName: login, profileImageURL: null },
  followers: 100,
  stream: viewers === undefined ? null : { id: `s${id}`, title: '', viewersCount: viewers, game: null },
});

function subscribe(...subscriptions: [id: string, login: string][]) {
  known.library = normalizeLibrary({
    subscriptions: subscriptions.map(([id, login]) => ({ id, login, displayName: login })),
  });
}

/** The page's rows, its context line, the number beside "Kanäle", and its texts without the marks. */
function page(query: string, loader: Loader<KeptAnswer>) {
  known.loader = loader;
  const html = renderToStaticMarkup(createElement(SearchPage, { query }));
  const all = (pattern: RegExp) => [...html.matchAll(pattern)].map((match) => match[1]!);
  return {
    rows: all(/<span class="tile-title one-line">([^<]*)</g),
    context: all(/<p class="page-subtitle">([^<]*)</g)[0] ?? null,
    count: all(new RegExp(`${text.channelsSection}<span class="section-count">([^<]*)<`, 'g'))[0] ?? null,
    loading: html.includes('class="spinner'),
    text: html.replace(/<[^>]*>/g, ' '),
  };
}

beforeAll(async () => {
  await i18next.use(initReactI18next).init({ resources, lng: 'de', interpolation: { escapeValue: false } });
});

beforeEach(() => {
  known.library = null;
  known.live = null;
});

describe('"Alle Ergebnisse"', () => {
  it('shows the subscriptions whose name holds the term at once, below the spinner, and counts them', () => {
    subscribe(['1', 'gronkh'], ['2', 'gronkhtv'], ['3', 'other']);
    const { rows, context, count, loading: spinner } = page('gron', loading);
    expect(rows).toEqual(['gronkh', 'gronkhtv']);
    expect([context, count, spinner]).toEqual(['2 Kanäle', '2', true]);
    // Nothing known yet: the spinner alone, and no number.
    expect(page('zzz', loading)).toMatchObject({ rows: [], context: null, count: null, loading: true });
  });

  it('adds the channel Twitch found, before the others', () => {
    subscribe(['1', 'gronkh'], ['2', 'gronkhtv']);
    const found = page('gron', answered({ channels: [channel('9', 'gron')] }));
    expect(found.rows).toEqual(['gron', 'gronkh', 'gronkhtv']);
    expect([found.context, found.count]).toEqual(['3 Kanäle · 0 Kategorien', '3']);
  });

  it('keeps the subscriptions when Twitch does not answer, below what it says', () => {
    subscribe(['1', 'gronkh']);
    const half = page('gron', answered({ failed: { channels: refused, categories: null } }));
    expect(half).toMatchObject({ rows: ['gronkh'], context: '1 Kanal · 0 Kategorien', count: '1' });
    expect(half.text.indexOf(text.channelsFailed)).toBeGreaterThan(0);
    expect(half.text.indexOf(text.channelsFailed)).toBeLessThan(half.text.indexOf('gronkh'));
    for (const [failure, words] of [
      [refused, text.channelsFailed],
      [null, connectionFailed],
    ] as const) {
      const none = page('gron', failed(failure));
      expect(none).toMatchObject({ rows: ['gronkh'], context: '1 Kanal', count: '1' });
      expect(none.text).toContain(words);
    }
    // Without such a subscription nothing is counted that Twitch did not answer.
    expect(page('zzz', failed(refused))).toMatchObject({ rows: [], context: null, count: null });
    expect(page('zzz', answered({ failed: { channels: refused, categories: null } }))).toMatchObject({
      context: '0 Kategorien',
      count: null,
    });
  });

  it('says that no channel is called exactly so, above the subscriptions that hold the term', () => {
    subscribe(['1', 'gronkh']);
    const none = (term: string) => text.noChannels.replace('{{term}}', term);
    const some = page('gron', answered({}));
    expect(some).toMatchObject({ rows: ['gronkh'], context: '1 Kanal · 0 Kategorien', count: '1' });
    expect(some.text.indexOf(none('gron'))).toBeGreaterThan(0);
    expect(some.text.indexOf(none('gron'))).toBeLessThan(some.text.indexOf('gronkh'));
    expect(page('zzz', answered({}))).toMatchObject({ rows: [], context: '0 Kanäle · 0 Kategorien', count: '0' });
    expect(page('zzz', answered({})).text).toContain(none('zzz'));
    // The name Twitch was asked for, as it stands in the address.
    expect(page('@Zzz', answered({})).text).toContain(none('zzz'));
    // A text Twitch was not asked for stands there as typed, as in the title.
    for (const typed of ['@', 'Dark Souls']) expect(page(typed, answered({})).text).toContain(none(typed));
    // Not beside a channel of that name, whether Twitch found it or only Lurk knows it (a banned one).
    const words = text.noChannels.split('„')[0]!;
    expect(page('gron', answered({ channels: [channel('9', 'gron')] })).text).not.toContain(words);
    expect(page('gronkh', answered({})).text).not.toContain(words);
    // Nor before Twitch has answered.
    expect(page('zzz', loading).text).not.toContain(words);
    expect(page('zzz', failed(refused)).text).not.toContain(words);
  });

  it('asks to check the connection when nothing came, also when the categories alone were asked for', () => {
    const noCategories = answered({ failed: { channels: null, categories: { kind: 'unanswered' } } });
    expect(page('just chatting', noCategories).text).toContain(connectionFailed);
    expect(page('just chatting', noCategories).text).not.toContain(text.categoriesFailed);
    // Here Twitch answered for the channel: the connection is there.
    expect(page('zzz', noCategories).text).toContain(text.categoriesFailed);
    expect(page('zzz', noCategories).text).not.toContain(connectionFailed);
  });

  it('follows the live status while it is open', () => {
    subscribe(['1', 'gronkh']);
    const answer = answered({ channels: [channel('1', 'gronkh')] });
    expect(page('gronkh', answer).text).not.toContain('Zuschauer');
    const ref = { id: '1', login: 'gronkh', displayName: 'gronkh', profileImageURL: null };
    const stream = {
      id: 's',
      title: '',
      viewersCount: 900,
      startedAt: null,
      previewImageURL: null,
      game: null,
      broadcaster: ref,
    };
    known.live = {
      ...emptyLiveState,
      statuses: { '1': { ref, followers: 100, stream, lastLiveAt: null } },
      lastRefresh: '2026-12-24T12:02:00Z',
      answeredAt: '2026-12-24T12:02:00Z',
    };
    const later = page('gronkh', answer);
    expect(later.rows).toEqual(['gronkh']);
    expect(later.text).toContain('900 Zuschauer');
    // The next refresh fails: the page does not go back to the answer from before.
    known.live = { ...known.live, lastRefresh: '2026-12-24T12:04:00Z', failed: true };
    expect(page('gronkh', answer).text).toContain('900 Zuschauer');
  });
});

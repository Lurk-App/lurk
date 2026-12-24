// The lists' filters in what Lurk asks Twitch for, with Electron's fetch stubbed: "Sprache der
// Streams", the tag of a category's page and the genre of Kategorien.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { creativeTag, irlTag } from '@shared/browse';
import { browseStreams, categories, categoryPage } from '../src/main/lists';

const asked = vi.hoisted((): { query: string; variables: Record<string, unknown> }[] => []);
/** What Twitch lists: the top categories, and those of a content tag (its id). */
const listed = vi.hoisted(() => ({ games: {} as Record<string, unknown[]> }));
vi.mock('electron', () => ({
  app: { getPath: () => '', getPreferredSystemLanguages: () => ['de-DE'] },
  net: {
    fetch: async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as (typeof asked)[number];
      asked.push(request);
      const [tag] = (request.variables['tags'] as string[] | undefined) ?? ['top'];
      const edges = (listed.games[tag!] ?? []).map((node) => ({ node }));
      const data = request.query.includes('games(') ? { games: { edges } } : { streams: null };
      return Response.json({ data });
    },
  },
}));

const shooter = '11111111-2222-3333-4444-555555555555';
const named = (id: string, localizedName: string | null) => ({ id, localizedName });
const chatting = { id: '1', name: 'Just Chatting', displayName: 'Just Chatting', tags: [named(irlTag, 'IRL')] };
const fortnite = { id: '2', name: 'Fortnite', displayName: 'Fortnite', tags: [named(shooter, 'Shooter')] };
const doom = { id: '3', name: 'DOOM', displayName: 'DOOM', tags: [named(shooter, 'Shooter')] };

const streamQuestions = () => asked.filter(({ query }) => query.includes('streams('));
/** Every question about streams – the lists of categories know no language. */
const languagesAsked = () => streamQuestions().map(({ variables }) => variables['languages']);

beforeEach(() => {
  asked.splice(0);
  listed.games = { top: [chatting, fortnite], [irlTag]: [chatting], [shooter]: [fortnite, doom] };
});

describe('the language of the streams', () => {
  it('goes out with every list of streams: Entdecken, also by content type and tag, and a category', async () => {
    await browseStreams('all', 'DE', 'VIEWER_COUNT', null);
    await browseStreams('esports', 'DE', 'RECENT', 'Speedrun');
    // Content types Twitch does not know: the streams of their categories.
    await browseStreams('irl', 'DE', 'VIEWER_COUNT', null);
    await categoryPage('Minecraft', 'DE', 'VIEWER_COUNT', null);
    expect(languagesAsked()).toEqual([['DE'], ['DE'], ['DE'], ['DE']]);
    for (const { query } of streamQuestions()) expect(query).toContain('languages: $languages');
  });

  it('is left out for every language, and for the ranking of the categories', async () => {
    await browseStreams('all', '', 'VIEWER_COUNT', null);
    await categoryPage('Minecraft', '', 'VIEWER_COUNT', null);
    await categories('esports');
    expect(languagesAsked()).toEqual([undefined, undefined, undefined]);
  });
});

describe('the tag of a category’s page', () => {
  it('goes out beside the language and the sort, and is left out without one', async () => {
    await categoryPage('Minecraft', 'DE', 'RECENT', 'Speedrun');
    await categoryPage('Minecraft', 'DE', 'RECENT', null);
    expect(asked.map(({ variables }) => variables)).toEqual([
      { name: 'Minecraft', languages: ['DE'], tags: ['Speedrun'] },
      { name: 'Minecraft', languages: ['DE'] },
    ]);
    for (const { query } of asked) {
      expect(query).toContain('$tags: [String!]');
      expect(query).toContain(
        'streams(first: 100, options: { languages: $languages, sort: RECENT, freeformTags: $tags })',
      );
    }
  });
});

describe('the genre of Kategorien', () => {
  const names = (list: { name: string }[]) => list.map(({ name }) => name);

  it('asks for the genre’s categories beside the content type’s list and puts them together', async () => {
    expect(names(await categories('irl', shooter))).toEqual([]);
    expect(asked.map(({ variables }) => variables['tags'])).toEqual([[irlTag], [shooter]]);
    expect(names(await categories('all', shooter))).toEqual(['Fortnite', 'DOOM']);
    expect(names(await categories('games', shooter))).toEqual(['Fortnite', 'DOOM']);
    asked.splice(0);
    expect(names(await categories('irl'))).toEqual(['Just Chatting']);
    expect(asked.map(({ variables }) => variables['tags'])).toEqual([[irlTag]]);
  });

  it('fails when Twitch does not answer for the genre: no list that only looks complete', async () => {
    Object.defineProperty(listed.games, shooter, {
      get: () => {
        throw new Error('timeout');
      },
    });
    await expect(categories('all', shooter)).rejects.toThrow('timeout');
  });

  it('knows the genres of the most watched categories, by the names Twitch gives them', async () => {
    const strategy = '99999999-2222-3333-4444-555555555555';
    const unnamed = '88888888-2222-3333-4444-555555555555';
    listed.games['top'] = [
      { ...fortnite, tags: [named(strategy, 'Strategie'), named(shooter, 'Shooter'), null] },
      { ...doom, tags: [named(shooter, 'Shooter'), named(unnamed, null)] },
      { ...chatting, tags: [named(irlTag, 'IRL'), named(creativeTag, 'Creative')] },
    ];
    // topGames() keeps its answer for five minutes: a fresh module asks.
    vi.resetModules();
    const { genres } = await import('../src/main/lists');
    expect(await genres()).toEqual([
      { id: unnamed, name: unnamed },
      { id: shooter, name: 'Shooter' },
      { id: strategy, name: 'Strategie' },
    ]);
    expect(asked[0]?.query).toContain('tags(tagType: CONTENT) { id localizedName }');
  });
});

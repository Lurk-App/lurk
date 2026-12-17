// "Sprache der Streams" in what Lurk asks Twitch for, with Electron's fetch stubbed.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { categoryPage, browseStreams, categories } from '../src/main/lists';

const asked = vi.hoisted((): { query: string; variables: Record<string, unknown> }[] => []);
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  net: {
    fetch: async (_url: string, init: RequestInit) => {
      const request = JSON.parse(init.body as string) as (typeof asked)[number];
      asked.push(request);
      const game = { id: '1', name: 'Just Chatting', displayName: 'Just Chatting', tags: [] };
      const data = request.query.includes('games(') ? { games: { edges: [{ node: game }] } } : { streams: null };
      return Response.json({ data });
    },
  },
}));

/** Every question about streams – the lists of categories know no language. */
const languagesAsked = () =>
  asked.filter(({ query }) => query.includes('streams(')).map(({ variables }) => variables['languages']);

describe('the language of the streams', () => {
  beforeEach(() => void asked.splice(0));

  it('goes out with every list of streams: Entdecken, also by content type and tag, and a category', async () => {
    await browseStreams('all', 'DE', 'VIEWER_COUNT', null);
    await browseStreams('esports', 'DE', 'RECENT', 'Speedrun');
    // Content types Twitch does not know: the streams of their categories.
    await browseStreams('irl', 'DE', 'VIEWER_COUNT', null);
    await categoryPage('Minecraft', 'DE', 'VIEWER_COUNT');
    expect(languagesAsked()).toEqual([['DE'], ['DE'], ['DE'], ['DE']]);
    for (const { query } of asked.filter(({ query }) => query.includes('streams(')))
      expect(query).toContain('languages: $languages');
  });

  it('is left out for every language, and for the ranking of the categories', async () => {
    await browseStreams('all', '', 'VIEWER_COUNT', null);
    await categoryPage('Minecraft', '', 'VIEWER_COUNT');
    await categories('esports');
    expect(languagesAsked()).toEqual([undefined, undefined, undefined]);
  });
});

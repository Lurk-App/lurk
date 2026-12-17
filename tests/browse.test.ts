import { describe, expect, it } from 'vitest';
import {
  categoriesOfType,
  contentTypes,
  creativeTag,
  findGenre,
  genresOf,
  irlTag,
  isMusic,
  matchesContent,
  mergeStreams,
  ofGenre,
  rankByStreams,
  sortStreams,
  suggestGenres,
  type BrowseStream,
  type CategoryWithTags,
} from '../src/shared/browse';
import { previewVariant, type StreamVariant } from '../src/shared/m3u8';
import { applyPatch, defaultSettings, normalizeSettings } from '../src/shared/settings';

function stream(id: string, viewers: number, startedAt: string, game?: string): BrowseStream {
  return {
    id,
    title: id,
    viewersCount: viewers,
    startedAt,
    previewImageURL: null,
    game: game ? { id: game, name: game, displayName: game } : null,
    broadcaster: { id, login: id, displayName: id, profileImageURL: null },
  };
}

/** Some of Twitch's content tags, as it calls them in German. */
const names: Record<string, string> = { [irlTag]: 'IRL', [creativeTag]: 'Creative', fps: 'Egoshooter', sho: 'Shooter' };

function game(id: string, name: string, tagIds: string[] = [], viewers = 0): CategoryWithTags {
  return {
    id,
    name,
    displayName: name,
    boxArtURL: null,
    viewersCount: viewers,
    tags: tagIds.map((tag) => ({ id: tag, name: names[tag] ?? tag })),
  };
}

describe('Entdecken and Kategorien', () => {
  it('sorts streams by viewers either way or by start', () => {
    const list = [stream('a', 5, '2026-11-23T10:00:00Z'), stream('b', 50, '2026-11-23T08:00:00Z')];
    expect(sortStreams(list, 'VIEWER_COUNT').map((s) => s.id)).toEqual(['b', 'a']);
    expect(sortStreams(list, 'VIEWER_COUNT_ASC').map((s) => s.id)).toEqual(['a', 'b']);
    expect(sortStreams(list, 'RECENT').map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('merges the streams of several categories once each, at most 100', () => {
    const first = Array.from({ length: 80 }, (_, index) => stream(`s${index}`, index, '2026-11-23T10:00:00Z'));
    const second = [
      first[0]!,
      ...Array.from({ length: 40 }, (_, i) => stream(`t${i}`, 1000 + i, '2026-11-23T10:00:00Z')),
    ];
    const merged = mergeStreams([first, second], 'VIEWER_COUNT');
    expect(merged).toHaveLength(100);
    expect(new Set(merged.map((s) => s.id)).size).toBe(100);
    expect(merged[0]!.id).toBe('t39');
  });

  it('sorts categories into content types as the macOS app does', () => {
    const all = [game('1', 'Just Chatting', [irlTag]), game('2', 'Minecraft'), game('3', 'Art', [creativeTag])];
    const creative = [
      game('3', 'Art', [creativeTag]),
      game('4', 'DJs', [creativeTag]),
      game('5', 'Music', [creativeTag]),
    ];
    expect(categoriesOfType('games', all, () => []).map((g) => g.name)).toEqual(['Minecraft']);
    expect(categoriesOfType('creative', [], () => creative).map((g) => g.name)).toEqual(['Art']);
    expect(categoriesOfType('music', [], () => creative).map((g) => g.name)).toEqual(['DJs', 'Music']);
    expect(isMusic({ name: 'Karaoke Nights' })).toBe(true);
  });

  it('ranks esports categories by the viewers of their esports streams', () => {
    const streams = [
      stream('a', 10, '2026-11-23T10:00:00Z', 'cs'),
      stream('b', 30, '2026-11-23T10:00:00Z', 'lol'),
      stream('c', 25, '2026-11-23T10:00:00Z', 'cs'),
    ];
    const ranked = rankByStreams(streams, [game('lol', 'League of Legends', [], 99)]);
    expect(ranked.map((g) => g.id)).toEqual(['cs', 'lol']);
    expect(ranked[0]!.viewersCount).toBe(35);
    expect(ranked[1]!.displayName).toBe('League of Legends');
  });

  it('knows which categories belong to a content type (the macOS app’s ContentType.matches)', () => {
    const all = [
      game('1', 'Just Chatting', [irlTag]),
      game('2', 'Minecraft'),
      game('3', 'Art', [creativeTag]),
      game('4', 'Music', [creativeTag]),
    ];
    const of = Object.fromEntries(
      contentTypes.map((content) => [content, all.filter((one) => matchesContent(content, one)).map((one) => one.id)]),
    );
    expect(of).toEqual({
      all: ['1', '2', '3', '4'],
      games: ['2'],
      irl: ['1'],
      music: ['4'],
      creative: ['3'],
      esports: ['1', '2', '3', '4'],
    });
  });

  it('keeps the filters, falling back for unknown values', () => {
    expect(defaultSettings.browse.language).toBe('');
    const german = applyPatch(defaultSettings, { browse: { language: 'DE', categoriesSort: 'RECENT' } });
    expect(german.browse.language).toBe('DE');
    // Categories sort by viewers only.
    expect(german.browse.categoriesSort).toBe('VIEWER_COUNT');
    expect(normalizeSettings({ browse: { browseContent: 'news', browseSort: 'VIEWER_COUNT_ASC' } }).browse).toEqual({
      ...defaultSettings.browse,
      browseSort: 'VIEWER_COUNT_ASC',
    });
  });

  it('previews in the smallest variant from 360p up', () => {
    const variant = (name: string, height: number | null, bandwidth: number): StreamVariant => ({
      name,
      height,
      bandwidth,
      url: name,
      isSource: false,
    });
    const variants = [
      variant('1080p60', 1080, 6_000_000),
      variant('360p30', 360, 700_000),
      variant('160p30', 160, 250_000),
    ];
    expect(previewVariant(variants)?.name).toBe('360p30');
    expect(previewVariant([variant('160p30', 160, 250_000)])?.name).toBe('160p30');
  });
});

describe('the genres of Kategorien', () => {
  const games = [
    game('1', 'Valorant', ['sho', 'fps']),
    game('2', 'Fortnite', ['sho']),
    game('3', 'Just Chatting', [irlTag]),
    game('4', 'Art', [creativeTag, 'rts']),
  ];
  const genres = genresOf(games, 'de');

  it('collects them once each by name, without the content types IRL and Creative', () => {
    expect(genres).toEqual([
      { id: 'fps', name: 'Egoshooter' },
      { id: 'rts', name: 'rts' },
      { id: 'sho', name: 'Shooter' },
    ]);
    const umlauts = [
      { ...games[0]!, tags: ['Rätsel', 'Sport', 'RPG', 'Ärger', 'Arcade'].map((id) => ({ id, name: id })) },
    ];
    expect(genresOf(umlauts, 'de').map(({ name }) => name)).toEqual(['Arcade', 'Ärger', 'Rätsel', 'RPG', 'Sport']);
  });

  it('finds a typed one whatever the case, and no unknown one', () => {
    expect(findGenre(genres, '  sHOOTER ')?.id).toBe('sho');
    expect(findGenre(genres, 'shoot')).toBeNull();
    expect(findGenre(genres, '')).toBeNull();
    expect(findGenre([], 'Shooter')).toBeNull();
  });

  it('suggests the one called exactly so first, the others in their order', () => {
    const suggested = (query: string) => suggestGenres(genres, query).map(({ name }) => name);
    // The field's own example: without the exact match first, Return would choose "Egoshooter".
    expect(suggested('Shooter')).toEqual(['Shooter', 'Egoshooter']);
    expect(suggested('shoot')).toEqual(['Egoshooter', 'Shooter']);
    expect(suggested(' SHOOTER ')).toEqual(['Shooter', 'Egoshooter']);
    expect(suggested('zzz')).toEqual([]);
  });

  it('finds umlauts pasted as a letter and its dots', () => {
    const names = [
      { id: 'rat', name: 'R\u00e4tsel' },
      { id: 'ueb', name: 'U\u0308bung' },
    ];
    expect(findGenre(names, 'ra\u0308tsel')?.id).toBe('rat');
    expect(findGenre(names, '\u00dcBUNG')?.id).toBe('ueb');
    expect(suggestGenres(names, 'ra\u0308t').map(({ id }) => id)).toEqual(['rat']);
    expect(suggestGenres(names, '\u00fcb').map(({ id }) => id)).toEqual(['ueb']);
  });

  it('keeps the listed categories of a genre and adds its further ones of the content type', () => {
    const tagged = [
      game('2', 'Fortnite', ['sho']),
      game('5', 'Doom', ['sho']),
      game('6', 'Shooter talk', ['sho', irlTag]),
    ];
    const ids = (list: CategoryWithTags[]) => list.map(({ id }) => id);
    expect(ids(ofGenre('all', games, tagged, 'sho'))).toEqual(['1', '2', '5', '6']);
    expect(ids(ofGenre('games', games, tagged, 'sho'))).toEqual(['1', '2', '5']);
    expect(ids(ofGenre('irl', [games[2]!], tagged, 'sho'))).toEqual(['6']);
    expect(ids(ofGenre('music', [], tagged, 'sho'))).toEqual([]);
  });
});

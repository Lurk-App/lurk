// Filters of Entdecken and Kategorien: content type, sort, language – as on twitch.tv.
// Port of ContentType, StreamSort and StreamLanguage from the native macOS app (lurk-macos,
// Sources/Lurk/Models.swift).

import type { ChannelRef, Game, GameRef } from './models';

export const contentTypes = ['all', 'games', 'irl', 'music', 'creative', 'esports'] as const;
export type ContentType = (typeof contentTypes)[number];

export const streamSorts = ['VIEWER_COUNT', 'VIEWER_COUNT_ASC', 'RECENT'] as const;
export type StreamSort = (typeof streamSorts)[number];

/** Language codes Twitch filters by; '' is every language. */
export const streamLanguages = ['', 'DE', 'EN', 'ES', 'FR', 'IT', 'PT', 'NL', 'PL', 'TR', 'RU', 'JA', 'KO'] as const;
export type StreamLanguage = (typeof streamLanguages)[number];

/** Content tags with which Twitch sorts categories. */
export const irlTag = '2610cff9-10ae-4cb3-8500-778e6722fbb5';
export const creativeTag = 'e36d0169-268a-4c62-a4f4-ddf61a0b3ae4';
/** Twitch has no content tag for it: esports streams carry this freeform tag. */
export const esportsTag = 'Esports';

export interface BrowseStream {
  id: string;
  title: string;
  viewersCount: number;
  startedAt: string | null;
  previewImageURL: string | null;
  game: GameRef | null;
  broadcaster: ChannelRef;
}

/** A content tag of categories: a genre such as "Shooter", in the interface language. */
export interface GameTag {
  id: string;
  name: string;
}

export interface CategoryWithTags extends Game {
  tags: GameTag[];
}

/** The longest tag Lurk asks Twitch for: the field takes no more, and the main process refuses it. */
export const maxTagLength = 50;

export function isMusic(game: { name: string }): boolean {
  const name = game.name.toLowerCase();
  return ['music', 'dj', 'singing', 'musik', 'karaoke'].some((word) => name.includes(word));
}

export function sortStreams(streams: BrowseStream[], sort: StreamSort): BrowseStream[] {
  const copy = [...streams];
  if (sort === 'VIEWER_COUNT') return copy.sort((a, b) => b.viewersCount - a.viewersCount);
  if (sort === 'VIEWER_COUNT_ASC') return copy.sort((a, b) => a.viewersCount - b.viewersCount);
  return copy.sort((a, b) => Date.parse(b.startedAt ?? '0') - Date.parse(a.startedAt ?? '0'));
}

/** Merges stream lists of several categories: each stream once, sorted, at most 100. */
export function mergeStreams(lists: BrowseStream[][], sort: StreamSort): BrowseStream[] {
  const seen = new Set<string>();
  const unique = lists.flat().filter((stream) => {
    if (seen.has(stream.id)) return false;
    seen.add(stream.id);
    return true;
  });
  return sortStreams(unique, sort).slice(0, 100);
}

const hasTag = (game: CategoryWithTags, id: string): boolean => game.tags.some((tag) => tag.id === id);

/** Whether a category belongs to a content type (esports cannot be told from a category). */
export function matchesContent(content: ContentType, game: CategoryWithTags): boolean {
  switch (content) {
    case 'all':
    case 'esports':
      return true;
    case 'irl':
      return hasTag(game, irlTag);
    case 'creative':
      return hasTag(game, creativeTag) && !isMusic(game);
    case 'music':
      return hasTag(game, creativeTag) && isMusic(game);
    case 'games':
      return !hasTag(game, irlTag) && !hasTag(game, creativeTag);
  }
}

/** The categories of a content type, from the top categories (as the macOS app filters them). */
export function categoriesOfType<T extends CategoryWithTags>(
  content: ContentType,
  all: T[],
  tagged: (tag: string) => T[],
): T[] {
  switch (content) {
    case 'all':
      return all;
    case 'irl':
      return tagged(irlTag);
    case 'creative':
      return tagged(creativeTag).filter((game) => !isMusic(game));
    case 'music':
      return tagged(creativeTag).filter(isMusic);
    case 'games':
      return all.filter((game) => matchesContent('games', game));
    case 'esports':
      return all;
  }
}

/** Categories ranked by the viewers of esports streams (Twitch has no esports category tag). */
export function rankByStreams<T extends CategoryWithTags>(
  streams: BrowseStream[],
  known: T[],
): (T | CategoryWithTags)[] {
  const viewers = new Map<string, number>();
  const games = new Map<string, GameRef>();
  for (const stream of streams) {
    if (!stream.game) continue;
    viewers.set(stream.game.id, (viewers.get(stream.game.id) ?? 0) + stream.viewersCount);
    games.set(stream.game.id, stream.game);
  }
  const byId = new Map(known.map((game) => [game.id, game]));
  return [...viewers.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => byId.get(id) ?? { ...games.get(id)!, boxArtURL: null, viewersCount: count, tags: [] });
}

/** The genres of these categories, once each, by name; without IRL and Creative, the content types. */
export function genresOf(games: CategoryWithTags[], language: string): GameTag[] {
  const byId = new Map(games.flatMap((game) => game.tags).map((tag) => [tag.id, tag]));
  byId.delete(irlTag);
  byId.delete(creativeTag);
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, language));
}

/** A genre's name for comparing: without its case, and "ä" one character, also when pasted as two. */
const folded = (name: string): string => name.normalize('NFC').toLowerCase();

/** The genre called so, whatever the case; null for an unknown one. */
export function findGenre(genres: readonly GameTag[], input: string): GameTag | null {
  const name = folded(input.trim());
  return genres.find((genre) => folded(genre.name) === name) ?? null;
}

/**
 * The genres whose name holds `query`, in their order. The one called exactly so comes first: the
 * first suggestion is marked, and "Shooter" with Return must not choose "Egoshooter" (the macOS app
 * does).
 */
export function suggestGenres(genres: readonly GameTag[], query: string): GameTag[] {
  const text = folded(query.trim());
  const exact = findGenre(genres, query);
  const others = genres.filter((genre) => genre !== exact && folded(genre.name).includes(text));
  return exact ? [exact, ...others] : others;
}

/**
 * A content type's categories of one genre: those already listed, then the genre's own (Twitch lists
 * up to 100) that belong to the content type.
 */
export function ofGenre(
  content: ContentType,
  listed: CategoryWithTags[],
  tagged: CategoryWithTags[],
  genreId: string,
): CategoryWithTags[] {
  const kept = listed.filter((game) => hasTag(game, genreId));
  const known = new Set(kept.map((game) => game.id));
  return [...kept, ...tagged.filter((game) => !known.has(game.id) && matchesContent(content, game))];
}

export function isStreamSort(value: unknown): value is StreamSort {
  return typeof value === 'string' && (streamSorts as readonly string[]).includes(value);
}

export function isContentType(value: unknown): value is ContentType {
  return typeof value === 'string' && (contentTypes as readonly string[]).includes(value);
}

export function isStreamLanguage(value: unknown): value is StreamLanguage {
  return typeof value === 'string' && (streamLanguages as readonly string[]).includes(value);
}

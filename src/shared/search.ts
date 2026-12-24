// Suggestions while typing in the sidebar search. Port of SearchModel from the native macOS app
// (lurk-macos, Sources/Lurk/Views/Search.swift).
//
// Channel order: exact match, then subscribed, then live (by viewers), then your own viewing time,
// then followers. A pasted twitch.tv link comes first; without one, "all results" comes last.

import type { LibraryState } from './library';
import { parseTwitchLink, type TwitchLink } from './links';
import type { LoadFailure } from './loadFailure';
import type { ChannelInfo, Game, SearchResults } from './models';
import type { LiveState } from './subscriptions';

export type Suggestion =
  | { kind: 'link'; id: string; link: TwitchLink }
  | { kind: 'channel'; id: string; channel: ChannelInfo; subscribed: boolean }
  | { kind: 'category'; id: string; game: Game }
  | { kind: 'all'; id: string; term: string };

/** What Lurk knows locally about the user's channels. Empty until the library is read. */
export interface SearchContext {
  subscriptions: readonly ChannelInfo[];
  isSubscribed(id: string): boolean;
  watchSeconds(id: string): number;
}

export const emptySearchContext: SearchContext = {
  subscriptions: [],
  isSubscribed: () => false,
  watchSeconds: () => 0,
};

/**
 * The context from the subscriptions, their last live status and the watch time (also of channels
 * that are not subscribed). A channel Twitch has not answered about yet is there without a stream and
 * without followers, as on macOS.
 */
export function searchContext(library: LibraryState | null, live: LiveState | null): SearchContext {
  if (!library) return emptySearchContext;
  const subscribed = new Set(library.subscriptions.map((entry) => entry.id));
  return {
    subscriptions: library.subscriptions.map(({ id, login, displayName, profileImageURL }) => {
      const status = live?.statuses[id];
      return status
        ? { ref: status.ref, followers: status.followers, stream: status.stream }
        : { ref: { id, login, displayName, profileImageURL }, followers: null, stream: null };
    }),
    isSubscribed: (id) => subscribed.has(id),
    watchSeconds: (id) => library.watchTime[id] ?? 0,
  };
}

/**
 * The name a term asks a channel by: as it is typed, without one "@" in front and in lower case, as in
 * the channel's address. Spaces inside stay: Lurk does not guess what was meant.
 */
export function channelName(term: string): string {
  return term.trim().replace(/^@/, '').toLowerCase();
}

export const maxChannelSuggestions = 6;
export const maxCategorySuggestions = 3;
/** Pause in typing before Twitch is asked. */
export const searchDebounceMs = 220;
/** How long the suggestions leave a term alone after an answer that lacks a half. */
export const searchRetryMs = 30_000;

/** An answer the suggestions keep for its term, and when it came (Date.now()). */
export interface KeptAnswer {
  results: SearchResults;
  at: number;
}

/** What is kept when Twitch answered neither half. */
export function failedSearch(failure: LoadFailure): SearchResults {
  return { channels: [], categories: [], failed: { channels: failure, categories: failure } };
}

/**
 * What stands below the suggestions when Twitch left the channel search unanswered; null when it did
 * answer. 'channels' names the twitch.tv link as the way that works. 'connection' is for no answer to
 * either half (no connection, a timeout): the link would not open then either.
 */
export type SearchNotice = 'channels' | 'connection' | null;

export function searchNotice(results: SearchResults): SearchNotice {
  if (!results.failed.channels) return null;
  const { channels, categories } = results.failed;
  return channels.kind === 'unanswered' && categories?.kind === 'unanswered' ? 'connection' : 'channels';
}

/**
 * The notice for the term in the field, after the one that stands there. An answer brings its own, or
 * none. While the answer is awaited, the one before it stays: Twitch refuses every term at present, and
 * the line would go and come back with each letter. An emptied field begins without it.
 */
export function nextNotice(standing: SearchNotice, term: string, answer: SearchResults | undefined): SearchNotice {
  if (answer) return searchNotice(answer);
  return term ? standing : null;
}

/**
 * Whether the suggestions ask Twitch for the term in the field. A whole answer is kept while Lurk
 * runs; one that lacks a half only for a while, so that a later try asks again, but not every key
 * stroke that leads back to the term. (The macOS app keeps a failed answer like any other.)
 */
export function asksTwitch(kept: KeptAnswer | undefined, now: number): boolean {
  if (!kept) return true;
  const { channels, categories } = kept.results.failed;
  return (channels !== null || categories !== null) && now - kept.at >= searchRetryMs;
}

export function channelScore(channel: ChannelInfo, term: string, context: SearchContext): number {
  const login = channel.ref.login.toLowerCase();
  const name = channel.ref.displayName.toLowerCase();
  let score = 0;
  if (login === term || name === term) score += 1000;
  else if (login.startsWith(term) || name.startsWith(term)) score += 250;
  else if (login.includes(term) || name.includes(term)) score += 60;
  if (context.isSubscribed(channel.ref.id)) score += 300;
  if (channel.stream) score += 120 + Math.log10(channel.stream.viewersCount + 1) * 25;
  const seconds = context.watchSeconds(channel.ref.id);
  if (seconds > 0) score += Math.log10(seconds + 1) * 40;
  if (channel.followers !== null) score += Math.log10(channel.followers + 1) * 30;
  return score;
}

export function buildSuggestions(
  query: string,
  remote: Pick<SearchResults, 'channels' | 'categories'> | undefined,
  context: SearchContext = emptySearchContext,
): Suggestion[] {
  const term = query.trim();
  if (!term) return [];
  const lower = term.toLowerCase();
  const list: Suggestion[] = [];
  const link = parseTwitchLink(term);
  if (link)
    list.push({
      kind: 'link',
      id: `l-${link.kind}-${'login' in link ? link.login : 'id' in link ? link.id : link.slug}`,
      link,
    });

  const byId = new Map<string, ChannelInfo>();
  for (const channel of context.subscriptions) {
    if (channel.ref.login.toLowerCase().includes(lower) || channel.ref.displayName.toLowerCase().includes(lower)) {
      byId.set(channel.ref.id, channel);
    }
  }
  for (const channel of remote?.channels ?? []) byId.set(channel.ref.id, channel);
  const ranked = [...byId.values()]
    .map((channel) => ({ channel, score: channelScore(channel, lower, context) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxChannelSuggestions);
  for (const { channel } of ranked) {
    list.push({
      kind: 'channel',
      id: `c-${channel.ref.id}`,
      channel,
      subscribed: context.isSubscribed(channel.ref.id),
    });
  }
  for (const game of (remote?.categories ?? []).slice(0, maxCategorySuggestions)) {
    list.push({ kind: 'category', id: `g-${game.id}`, game });
  }
  if (!link) list.push({ kind: 'all', id: `a-${term}`, term });
  return list;
}

/** Arrow keys: moves the highlight with wrap-around; from nothing, down starts at the top. */
export function moveHighlight(current: number | null, delta: number, count: number): number | null {
  if (count === 0) return null;
  const start = current ?? (delta > 0 ? -1 : count);
  return (((start + delta) % count) + count) % count;
}

/**
 * The highlighted row in the list as it is now. The highlight belongs to the suggestion, not to its
 * row: Twitch's answer, the live status and the watch time re-order an open list, and Return must
 * open what was marked. A suggestion that is gone leaves no highlight. (The macOS app keeps the row,
 * but re-orders its list only when Twitch answers.)
 */
export function highlightedRow(suggestions: readonly Suggestion[], id: string | null): number | null {
  if (id === null) return null;
  const row = suggestions.findIndex((suggestion) => suggestion.id === id);
  return row < 0 ? null : row;
}

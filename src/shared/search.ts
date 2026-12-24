// Suggestions while typing in the sidebar search. Port of SearchModel from the native macOS app
// (lurk-macos, Sources/Lurk/Views/Search.swift).
//
// Twitch finds a channel only by its exact name; by a part of it Lurk finds the subscriptions.
// Channel order: exact match, subscribed, live (by viewers), your own viewing time, followers – each
// counts (channelScore). A pasted twitch.tv link comes first; without one, "all results" comes last.

import type { LibraryState } from './library';
import { isLogin, parseTwitchLink, type TwitchLink } from './links';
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
  /** When Twitch told the live status that `subscriptions` has of a channel (Date.now()); null when unknown. */
  statusAt(id: string): number | null;
}

export const emptySearchContext: SearchContext = {
  subscriptions: [],
  isSubscribed: () => false,
  watchSeconds: () => 0,
  statusAt: () => null,
};

/**
 * The context from the subscriptions, their last live status and the watch time (also of channels
 * that are not subscribed). A channel Twitch has not answered about yet is there without a stream and
 * without followers, as on macOS.
 */
export function searchContext(library: LibraryState | null, live: LiveState | null): SearchContext {
  if (!library) return emptySearchContext;
  const subscribed = new Set(library.subscriptions.map((entry) => entry.id));
  // After a failed refresh the statuses are the ones before it, and nobody noted when they came.
  const refreshed = live?.lastRefresh && !live.failed ? Date.parse(live.lastRefresh) : null;
  return {
    subscriptions: library.subscriptions.map(({ id, login, displayName, profileImageURL }) => {
      const status = live?.statuses[id];
      return status
        ? { ref: status.ref, followers: status.followers, stream: status.stream }
        : { ref: { id, login, displayName, profileImageURL }, followers: null, stream: null };
    }),
    isSubscribed: (id) => subscribed.has(id),
    watchSeconds: (id) => library.watchTime[id] ?? 0,
    statusAt: (id) => (live?.statuses[id] ? refreshed : null),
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
 * Whether the suggestions ask Twitch for the term in the field. A whole answer is kept while Lurk
 * runs; one that lacks a half only for a while, so that a later try asks again, but not every key
 * stroke that leads back to the term. (The macOS app keeps a failed answer like any other.)
 */
export function asksTwitch(kept: KeptAnswer | undefined, now: number): boolean {
  if (!kept) return true;
  const { channels, categories } = kept.results.failed;
  return (channels !== null || categories !== null) && now - kept.at >= searchRetryMs;
}

/** Whether a channel is called exactly so (`name`: channelName), in its address or as Twitch writes it. */
function isCalled({ ref }: ChannelInfo, name: string): boolean {
  return ref.login.toLowerCase() === name || ref.displayName.toLowerCase() === name;
}

/**
 * Whether there is no channel called like the term: Twitch answered, and none of those listed has the
 * name. A subscription can have it although Twitch finds none – a banned channel, or a name that Twitch
 * shows in another script than the address.
 */
export function noneCalled(query: string, results: SearchResults, listed: readonly ChannelInfo[]): boolean {
  return !results.failed.channels && !listsCalled(query, listed);
}

const listsCalled = (query: string, listed: readonly ChannelInfo[]): boolean =>
  listed.some((channel) => isCalled(channel, channelName(query)));

/**
 * What stands below the suggestions besides them. 'connection': nothing came from Twitch at all (no
 * connection, a timeout). 'channels': Twitch did not answer for the channel. 'unknown': there is no
 * channel called exactly so. Null: nothing to say.
 */
export type SearchNotice = 'connection' | 'channels' | 'unknown' | null;

export function searchNotice(query: string, results: SearchResults, listed: readonly ChannelInfo[]): SearchNotice {
  const { channels, categories } = results.failed;
  // For a term that can be no channel's name, Twitch is asked for the categories alone.
  const channelUnanswered = channels ? channels.kind === 'unanswered' : !isLogin(channelName(query));
  if (channelUnanswered && categories?.kind === 'unanswered') return 'connection';
  if (channels) return 'channels';
  return noneCalled(query, results, listed) ? 'unknown' : null;
}

/**
 * The notice for the term in the field, after the one that stands there; `listed` are the channels the
 * suggestions show. An answer brings its own, or none. While the answer is awaited, the one before it
 * stays: most beginnings of a name are no channel's, and the line would go and come back with each
 * letter – unless a subscription called exactly so is listed above it. An emptied field begins without it.
 */
export function nextNotice(
  standing: SearchNotice,
  query: string,
  answer: SearchResults | undefined,
  listed: readonly ChannelInfo[],
): SearchNotice {
  if (answer) return searchNotice(query, answer, listed);
  if (!query || (standing === 'unknown' && listsCalled(query, listed))) return null;
  return standing;
}

/**
 * The channels a term finds, each once: the user's own subscriptions whose name holds it, and those of
 * Twitch's answer. What is known of a channel that is both is the newer of the two: the answer is kept,
 * while the live status is asked again every two minutes.
 */
function foundChannels(name: string, answer: KeptAnswer | undefined, context: SearchContext): ChannelInfo[] {
  const byId = new Map<string, ChannelInfo>();
  for (const channel of name ? context.subscriptions : []) {
    if (channel.ref.login.toLowerCase().includes(name) || channel.ref.displayName.toLowerCase().includes(name))
      byId.set(channel.ref.id, channel);
  }
  for (const channel of answer?.results.channels ?? []) {
    const { id } = channel.ref;
    const newerStatus = byId.has(id) && (context.statusAt(id) ?? 0) > answer!.at;
    if (!newerStatus) byId.set(id, channel);
  }
  return [...byId.values()];
}

/**
 * How near a channel is to the user and to `name` (channelName). The exact name of a subscription weighs
 * 1000, as in the macOS app: typed out in full, it stands above every other. That of another channel
 * weighs 450: every beginning that is typed is looked up too, and an unknown channel "gro" must not stand
 * above the subscribed Gronkh. It is still enough for a channel typed out in full to stand above small
 * subscriptions that begin alike, and above offline ones that only hold the name.
 */
export function channelScore(channel: ChannelInfo, name: string, context: SearchContext): number {
  const login = channel.ref.login.toLowerCase();
  const displayName = channel.ref.displayName.toLowerCase();
  const subscribed = context.isSubscribed(channel.ref.id);
  let score = 0;
  if (isCalled(channel, name)) score += subscribed ? 1000 : 450;
  else if (login.startsWith(name) || displayName.startsWith(name)) score += 250;
  else if (login.includes(name) || displayName.includes(name)) score += 60;
  if (subscribed) score += 300;
  if (channel.stream) score += 120 + Math.log10(channel.stream.viewersCount + 1) * 25;
  const seconds = context.watchSeconds(channel.ref.id);
  if (seconds > 0) score += Math.log10(seconds + 1) * 40;
  if (channel.followers !== null) score += Math.log10(channel.followers + 1) * 30;
  return score;
}

export function buildSuggestions(
  query: string,
  answer: KeptAnswer | undefined,
  context: SearchContext = emptySearchContext,
): Suggestion[] {
  const term = query.trim();
  if (!term) return [];
  const list: Suggestion[] = [];
  const link = parseTwitchLink(term);
  if (link)
    list.push({
      kind: 'link',
      id: `l-${link.kind}-${'login' in link ? link.login : 'id' in link ? link.id : link.slug}`,
      link,
    });

  const name = channelName(term);
  const ranked = foundChannels(name, answer, context)
    .map((channel) => ({ channel, score: channelScore(channel, name, context) }))
    .sort((a, b) => b.score - a.score)
    .map(({ channel }) => channel);
  // The channel called exactly so is never cut off: nothing else finds it.
  const cutOff = ranked.slice(maxChannelSuggestions).find((channel) => isCalled(channel, name));
  const shown = cutOff
    ? [...ranked.slice(0, maxChannelSuggestions - 1), cutOff]
    : ranked.slice(0, maxChannelSuggestions);
  for (const channel of shown) {
    list.push({
      kind: 'channel',
      id: `c-${channel.ref.id}`,
      channel,
      subscribed: context.isSubscribed(channel.ref.id),
    });
  }
  for (const game of (answer?.results.categories ?? []).slice(0, maxCategorySuggestions)) {
    list.push({ kind: 'category', id: `g-${game.id}`, game });
  }
  if (!link) list.push({ kind: 'all', id: `a-${term}`, term });
  return list;
}

/**
 * The channels of "Alle Ergebnisse": all that the suggestions choose from, so never fewer than they show.
 * The one called exactly so first, then the live ones, then by followers.
 */
export function resultChannels(query: string, answer: KeptAnswer | undefined, context: SearchContext): ChannelInfo[] {
  const name = channelName(query);
  return foundChannels(name, answer, context).sort(
    (a, b) =>
      Number(isCalled(b, name)) - Number(isCalled(a, name)) ||
      Number(b.stream !== null) - Number(a.stream !== null) ||
      (b.followers ?? 0) - (a.followers ?? 0),
  );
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

// The search model behind the sidebar field: suggestions while typing – the subscriptions at once,
// Twitch's after a short pause –, the highlight for the arrow keys, and the answer kept per term.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readFailure } from '@shared/loadFailure';
import {
  asksTwitch,
  buildSuggestions,
  failedSearch,
  highlightedRow,
  moveHighlight,
  nextNotice,
  searchDebounceMs,
  type KeptAnswer,
  type SearchContext,
  type SearchNotice,
  type Suggestion,
} from '@shared/search';

export interface SearchModel {
  text: string;
  setText(text: string): void;
  suggestions: Suggestion[];
  loading: boolean;
  /** What stands below the suggestions: no channel is called so, or Twitch did not answer (nextNotice). */
  notice: SearchNotice;
  /** The field has the focus again: a term whose answer lacks a half may be asked for once more. */
  revisit(): void;
  highlighted: number | null;
  setHighlighted(index: number | null): void;
  move(delta: number): void;
}

/** `context`: what Lurk knows about the user's channels (searchContext); kept by the caller between renders. */
export function useSearch(context: SearchContext): SearchModel {
  const [text, setTextState] = useState('');
  // The suggestion's id, not its row: the list re-orders while it is open.
  const [marked, setMarked] = useState<string | null>(null);
  const [cache, setCache] = useState<ReadonlyMap<string, KeptAnswer>>(new Map());
  const [standing, setStanding] = useState<SearchNotice>(null);
  const [visits, setVisits] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  // Terms whose answer is on its way.
  const asked = useRef(new Set<string>());
  const timer = useRef<number | undefined>(undefined);

  const term = text.trim();
  const key = term.toLowerCase();
  const answer = cache.get(key);
  const suggestions = useMemo(() => buildSuggestions(term, answer, context), [term, answer, context]);
  const highlighted = highlightedRow(suggestions, marked);
  // Twitch is not asked for a pasted link: it opens by itself.
  const isLink = suggestions.some((suggestion) => suggestion.kind === 'link');
  const listed = suggestions.flatMap((suggestion) => (suggestion.kind === 'channel' ? [suggestion.channel] : []));
  const notice = nextNotice(standing, key, answer?.results, listed);
  if (notice !== standing) setStanding(notice);

  const setText = useCallback((value: string) => {
    setTextState(value);
    setMarked(null);
  }, []);

  const revisit = useCallback(() => setVisits((count) => count + 1), []);

  // An answer changes the cache and runs this again; asksTwitch then leaves the term alone, so a
  // refusal never leads to the next request.
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (asked.current.has(key)) {
      setPending(key);
      return;
    }
    if (!key || isLink || !asksTwitch(cache.get(key), Date.now())) {
      setPending(null);
      return;
    }
    setPending(key);
    timer.current = window.setTimeout(() => {
      asked.current.add(key);
      window.lurk.twitch
        .search(term)
        .catch((error: unknown) => failedSearch(readFailure(error) ?? { kind: 'unanswered' }))
        .then((results) => {
          asked.current.delete(key);
          setCache((previous) => new Map(previous).set(key, { results, at: Date.now() }));
          setPending((current) => (current === key ? null : current));
        });
    }, searchDebounceMs);
    return () => window.clearTimeout(timer.current);
  }, [key, term, isLink, cache, visits]);

  // Gone from the list: not marked again should it come back.
  useEffect(() => {
    if (marked !== null && highlighted === null) setMarked(null);
  }, [marked, highlighted]);

  return {
    text,
    setText,
    suggestions,
    loading: pending !== null && pending === key,
    notice: isLink ? null : notice,
    revisit,
    highlighted,
    setHighlighted: (index) => setMarked(index === null ? null : (suggestions[index]?.id ?? null)),
    move: (delta) =>
      setMarked((current) => {
        const row = moveHighlight(highlightedRow(suggestions, current), delta, suggestions.length);
        return row === null ? null : (suggestions[row]?.id ?? null);
      }),
  };
}

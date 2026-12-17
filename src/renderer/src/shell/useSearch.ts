// The search model behind the sidebar field: suggestions while typing – the subscriptions at once,
// Twitch's after a short pause –, the highlight for the arrow keys, and a cache per term.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SearchResults } from '@shared/models';
import {
  buildSuggestions,
  highlightedRow,
  moveHighlight,
  searchDebounceMs,
  type SearchContext,
  type Suggestion,
} from '@shared/search';

export interface SearchModel {
  text: string;
  setText(text: string): void;
  suggestions: Suggestion[];
  loading: boolean;
  highlighted: number | null;
  setHighlighted(index: number | null): void;
  move(delta: number): void;
}

/** `context`: what Lurk knows about the user's channels (searchContext); kept by the caller between renders. */
export function useSearch(context: SearchContext): SearchModel {
  const [text, setTextState] = useState('');
  // The suggestion's id, not its row: the list re-orders while it is open.
  const [marked, setMarked] = useState<string | null>(null);
  const [cache, setCache] = useState<ReadonlyMap<string, SearchResults>>(new Map());
  const [pending, setPending] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const term = text.trim();
  const key = term.toLowerCase();
  const answer = cache.get(key);
  const suggestions = useMemo(() => buildSuggestions(term, answer, context), [term, answer, context]);
  const highlighted = highlightedRow(suggestions, marked);

  const setText = useCallback((value: string) => {
    setTextState(value);
    setMarked(null);
  }, []);

  useEffect(() => {
    window.clearTimeout(timer.current);
    if (!key || cache.has(key) || buildSuggestions(term, undefined).some((s) => s.kind === 'link')) {
      setPending(null);
      return;
    }
    setPending(key);
    timer.current = window.setTimeout(() => {
      window.lurk.twitch
        .search(term)
        .catch((): SearchResults => ({ channels: [], categories: [] }))
        .then((results) => {
          setCache((previous) => new Map(previous).set(key, results));
          setPending((current) => (current === key ? null : current));
        });
    }, searchDebounceMs);
    return () => window.clearTimeout(timer.current);
  }, [key, term, cache]);

  // Gone from the list: not marked again should it come back.
  useEffect(() => {
    if (marked !== null && highlighted === null) setMarked(null);
  }, [marked, highlighted]);

  return {
    text,
    setText,
    suggestions,
    loading: pending !== null && pending === key,
    highlighted,
    setHighlighted: (index) => setMarked(index === null ? null : (suggestions[index]?.id ?? null)),
    move: (delta) =>
      setMarked((current) => {
        const row = moveHighlight(highlightedRow(suggestions, current), delta, suggestions.length);
        return row === null ? null : (suggestions[row]?.id ?? null);
      }),
  };
}

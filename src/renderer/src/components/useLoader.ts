// A list loaded from the main process: its items, whether a request is out, the failure. A newer
// request wins; an answer to an older one (filters changed meanwhile) is dropped. Port of the macOS
// app's ListLoader (lurk-macos, Sources/Lurk/Views/Components.swift).

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readFailure, type LoadFailure } from '@shared/loadFailure';

export interface Loader<T> {
  items: T[];
  loading: boolean;
  /** An answer (or a failure) has arrived at least once. */
  loaded: boolean;
  error: string | null;
  /** With `error`: what Twitch answered instead, for a page that words it itself; null when nothing came. */
  failure: LoadFailure | null;
  reload(): void;
}

type List<T> = Omit<Loader<T>, 'reload'>;

/** Nothing has arrived for the key yet. */
const blank: List<never> = { items: [], loading: true, loaded: false, error: null, failure: null };

/** `key` names what is asked; a new key loads again from scratch. Null waits (settings not read yet). */
export function useLoader<T>(key: string | null, load: () => Promise<T[]>): Loader<T> {
  const { t } = useTranslation('common');
  // With the key it was asked for: a page is drawn with its new key before what the effect below sets is
  // drawn too (after a click, a frame later), and until then the list of the key before must not stand
  // under the new one.
  const [kept, setKept] = useState<{ key: string | null; list: List<T> }>({ key: null, list: blank });
  const latest = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  const run = useCallback(
    (fresh: boolean) => {
      const request = ++latest.current;
      setKept((previous) => ({
        key,
        // A retry keeps the failure on screen until a load succeeds (as the macOS app's loader).
        list: fresh || previous.key !== key ? blank : { ...previous.list, loading: true },
      }));
      loadRef.current().then(
        (items) => {
          if (request === latest.current)
            setKept({ key, list: { items, loading: false, loaded: true, error: null, failure: null } });
        },
        (error: unknown) => {
          if (request !== latest.current) return;
          // A refresh that fails keeps what was there, with the failure above it (as the macOS
          // app's LoaderStatus). Twitch's own messages are technical English, so the page says
          // what to do instead.
          setKept((previous) => ({
            key,
            list: {
              items: previous.list.items,
              loading: false,
              loaded: true,
              error: t('connectionFailed'),
              failure: readFailure(error),
            },
          }));
        },
      );
    },
    [key, t],
  );

  useEffect(() => {
    if (key !== null) run(true);
  }, [key, run]);

  const reload = useCallback(() => run(false), [run]);
  return { ...(kept.key === key ? kept.list : blank), reload };
}

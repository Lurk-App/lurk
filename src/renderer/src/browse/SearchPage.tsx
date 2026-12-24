// "Alle Ergebnisse": categories (one row that scrolls sideways) and channels for a search term: the one
// called exactly so, and the subscriptions whose name holds it.
// Port of SearchView of the macOS app (lurk-macos, Sources/Lurk/Views/BrowseViews.swift).

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCompact, formatViewers } from '@shared/format';
import { isLogin } from '@shared/links';
import type { ChannelInfo } from '@shared/models';
import { channelName, noneCalled, resultChannels, searchContext, searchNotice, type KeptAnswer } from '@shared/search';
import { LoadState, Page, PageHeader, SectionTitle } from '../components';
import './browse.css';
import { CategoryTile, ChannelRow } from '../components/tiles';
import { useLoader } from '../components/useLoader';
import { useLibrary, useLive } from '../useLibrary';

export function SearchPage({ query }: { query: string }) {
  const { t, i18n } = useTranslation('browse');
  const library = useLibrary();
  const live = useLive();
  // One answer holds both lists; the loader keeps it as a list of one.
  const loader = useLoader<KeptAnswer>(query, async () => [
    { results: await window.lurk.twitch.search(query), at: Date.now() },
  ]);
  const answer = loader.items[0];
  const results = answer?.results ?? null;
  // The subscriptions among them are there before Twitch answers, and also when it does not.
  const channels = useMemo(
    () => resultChannels(query, answer, searchContext(library, live)),
    [query, answer, library, live],
  );
  const games = results?.categories ?? [];
  const name = channelName(query);
  // Counted is what the page shows, and "0" only what Twitch answered (the macOS app says "0 Kanäle · 0
  // Kategorien" while it searches).
  const countsChannels = channels.length > 0 || (results !== null && !results.failed.channels);
  const counts = [
    ...(countsChannels ? [t('search.channels', { count: channels.length })] : []),
    ...(results && !results.failed.categories ? [t('search.categories', { count: games.length })] : []),
  ].join(' · ');

  /**
   * Lurk's spinner and failure view: on top of the page until Twitch answered a half, then in the place
   * of the half it left out, as for the videos of the channel page. The subscriptions stay below it, and
   * as it keeps its height, they stand still when "Erneut versuchen" brings the spinner. `text` says what
   * Twitch does not answer. When nothing came at all – no connection, a timeout –, the loader's own text
   * stands there, as in the suggestions (searchNotice). "Erneut versuchen" asks for both halves.
   */
  const loadState = (text: string) => (
    <LoadState
      loader={{ ...loader, items: [], error: loader.error !== null && !loader.failure ? loader.error : text }}
      failedTitle={t('search.failedTitle')}
      emptyText=""
    />
  );

  function subtitle(info: ChannelInfo): string {
    if (info.stream) {
      const viewers = info.stream.viewersCount;
      return [
        viewers > 0 ? t('shell:search.viewers', { value: formatViewers(viewers, i18n.language) }) : t('search.live'),
        ...(info.stream.game ? [info.stream.game.displayName] : []),
      ].join(' · ');
    }
    return info.followers !== null
      ? t('search.followers', { value: formatCompact(info.followers, i18n.language) })
      : t('search.offline');
  }

  return (
    <Page>
      <PageHeader title={t('search.title', { term: query })} subtitle={counts || null} />
      {results === null ? (
        loadState(t('search.channelsFailed'))
      ) : results.failed.categories ? (
        <>
          <SectionTitle title={t('search.categoriesSection')} />
          {loadState(
            // Nothing came at all, when the term can be no channel's name and the categories alone were asked.
            searchNotice(query, results, channels) === 'connection'
              ? t('common:connectionFailed')
              : t('search.categoriesFailed'),
          )}
        </>
      ) : games.length ? (
        <>
          <SectionTitle title={t('search.categoriesSection')} count={games.length} />
          <div className="category-strip">
            {games.map((game) => (
              <CategoryTile key={game.id} game={game} />
            ))}
          </div>
        </>
      ) : null}
      {results !== null || channels.length ? (
        <>
          <SectionTitle title={t('search.channelsSection')} count={countsChannels ? channels.length : undefined} />
          {results?.failed.channels ? loadState(t('search.channelsFailed')) : null}
          {results && noneCalled(query, results, channels) ? (
            // The name as Twitch was asked for it: without the "@", which is not why none was found. A text
            // that can be no channel's name was not asked for, and stands there as typed.
            <p className="search-empty">{t('search.noChannels', { term: isLogin(name) ? name : query })}</p>
          ) : null}
          {channels.length ? (
            <div className="channel-grid">
              {channels.map((info) => (
                <ChannelRow
                  key={info.ref.id}
                  channel={info.ref}
                  subtitle={subtitle(info)}
                  live={info.stream !== null}
                  game={info.stream?.game ?? null}
                />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}

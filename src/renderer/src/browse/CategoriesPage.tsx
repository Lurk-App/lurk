// "Kategorien": the most watched categories by content type and genre, sorted by viewers. Port of
// CategoriesView of the macOS app (lurk-macos, Sources/Lurk/Views/BrowseViews.swift).

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LayoutGrid } from 'lucide-react';
import { findGenre, suggestGenres, type CategoryWithTags, type GameTag } from '@shared/browse';
import type { Platform } from '@shared/ipc';
import type { BrowseSettings } from '@shared/settings';
import { LoadState, Page, PageHeader } from '../components';
import { FilterBar, SortPicker, TagSearchField } from '../components/filters';
import { CategoryTile } from '../components/tiles';
import { useLoader } from '../components/useLoader';
import { useSettings } from '../useSettings';
import { RefreshButton, useRefreshCommand } from './parts';

const categorySorts = ['VIEWER_COUNT', 'VIEWER_COUNT_ASC'] as const;

function setBrowse(patch: Partial<BrowseSettings>) {
  void window.lurk.settings.update({ browse: patch });
}

export function CategoriesPage({ platform, active }: { platform: Platform; active: boolean }) {
  const { t } = useTranslation('browse');
  const settings = useSettings()?.browse ?? null;
  // Stays with another content type; not kept beyond the page, as on macOS.
  const [genre, setGenre] = useState<GameTag | null>(null);
  const [genres, setGenres] = useState<GameTag[]>([]);
  const loader = useLoader<CategoryWithTags>(
    settings ? `${settings.categoriesContent}|${genre?.id ?? ''}` : null,
    () =>
      settings ? window.lurk.browse.categories(settings.categoriesContent, genre?.id ?? null) : Promise.resolve([]),
  );
  useRefreshCommand(active, loader.reload);

  // The genres the field knows are those of the most watched categories. Asked for after the list,
  // whose answer mostly holds them already; when that fails, again after every further list, also
  // after "Aktualisieren" (the macOS app waits for another filter).
  const { items, loaded, loading } = loader;
  const missing = genres.length === 0;
  useEffect(() => {
    if (!missing || !loaded || loading) return;
    let current = true;
    window.lurk.browse.genres().then(
      (found) => current && setGenres(found),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [missing, loaded, loading, items]);

  const sort = settings?.categoriesSort ?? 'VIEWER_COUNT';
  // Sorting needs no new request: the list is the same, only its order changes.
  const games = useMemo(() => {
    const direction = sort === 'VIEWER_COUNT_ASC' ? 1 : -1;
    return [...loader.items].sort((a, b) => direction * ((a.viewersCount ?? 0) - (b.viewersCount ?? 0)));
  }, [loader.items, sort]);

  const subtitle = settings
    ? [
        settings.categoriesContent === 'all' ? t('categories.allTopics') : t(`content.${settings.categoriesContent}`),
        t(`sort.${sort}`),
        ...(genre ? [`#${genre.name}`] : []),
      ].join(' · ')
    : null;

  return (
    <Page>
      <PageHeader title={t('shell:pages.categories')} subtitle={subtitle}>
        {settings ? (
          <SortPicker
            options={categorySorts}
            value={settings.categoriesSort}
            onChange={(categoriesSort) => setBrowse({ categoriesSort })}
          />
        ) : null}
        <RefreshButton platform={platform} loader={loader} />
      </PageHeader>
      {settings ? (
        <FilterBar
          content={settings.categoriesContent}
          onContent={(categoriesContent) => setBrowse({ categoriesContent })}
        >
          <TagSearchField
            tag={genre?.name ?? null}
            onTag={(name) => setGenre(name === null ? null : findGenre(genres, name))}
            placeholder={t('categories.genrePlaceholder')}
            suggest={async (query) => suggestGenres(genres, query).map((found) => found.name)}
            normalize={(input) => findGenre(genres, input)?.name ?? null}
          />
        </FilterBar>
      ) : null}
      <LoadState loader={loader} emptyIcon={LayoutGrid} emptyText={t('categories.emptyText')} />
      {games.length ? (
        <div className="category-grid">
          {games.map((game) => (
            <CategoryTile key={game.id} game={game} />
          ))}
        </div>
      ) : null}
    </Page>
  );
}

import type { TFunction } from 'i18next';
import type { NavigationState } from './router';

/**
 * The window's title for the page in front, as on macOS: the section, the search's term, the category,
 * the channel (`channelNames`: as its page learned it from Twitch). Null for the player: it names the
 * window itself. `t` of the namespace 'shell'.
 */
export function windowTitle(
  state: NavigationState,
  channelNames: ReadonlyMap<string, string>,
  t: TFunction<'shell'>,
): string | null {
  const top = state.path.at(-1);
  switch (top?.kind) {
    case 'play':
      return null;
    case 'channel':
      return channelNames.get(top.login) ?? top.displayName ?? top.login;
    case 'category':
      return top.game.displayName;
    case 'clip':
      return t('pages.clip');
    case undefined:
      return state.section === 'search' ? state.query || t('search.label') : t(`pages.${state.section}`);
  }
}

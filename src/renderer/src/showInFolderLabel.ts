import type { TFunction } from 'i18next';
import { appInfo } from './boot';

/** "Im Finder zeigen", "Im Explorer zeigen" or "Im Dateimanager zeigen": the label of every such button. */
export function showInFolderLabel(t: TFunction): string {
  return t(`common:showInFolder.${appInfo().platform}`);
}

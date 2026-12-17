// The settings tab "Daten": import and export of the subscriptions, where Lurk keeps its files, and
// removing every subscription. Follows DataSettings of the macOS app (lurk-macos,
// Sources/Lurk/Views/SettingsView.swift); what an import or export did is told in a system message, as
// on the Abos page.

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TriangleAlert } from 'lucide-react';
import type { DataState } from '@shared/dataFiles';
import { formatNumber } from '@shared/format';
import { Icon } from '../components';
import { showInFolderLabel } from '../showInFolderLabel';
import { useLibrary } from '../useLibrary';
import { FormSection, ValueRow } from './form';

export function DataSettings() {
  const { t, i18n } = useTranslation('settings');
  const library = useLibrary();
  const [state, setState] = useState<DataState | null>(null);
  useEffect(() => {
    let alive = true;
    // Once: whether library.json could be read is settled when Lurk starts.
    void window.lurk.data.state().then((value) => alive && setState(value));
    return () => {
      alive = false;
    };
  }, []);
  if (!library || !state) return <div className="form" />;

  const count = library.subscriptions.length;
  const { exportFile, importFile, removeAll } = window.lurk.subscriptions;
  return (
    <div className="form">
      {state.libraryBlocked ? (
        <section className="form-section">
          <div className="form-group">
            <div className="form-row">
              <p className="warning-line" role="status">
                <Icon icon={TriangleAlert} size={14} />
                {t('data.blocked')}
              </p>
            </div>
          </div>
        </section>
      ) : null}

      <FormSection title={t('data.subscriptionsSection', { number: formatNumber(count, i18n.language) })}>
        <div className="form-row">
          <button type="button" className="button" disabled={state.libraryBlocked} onClick={() => void importFile()}>
            {t('browse:subs.import')}
          </button>
        </div>
        {/* Also while library.json is blocked: a file of its own keeps what this session subscribed to. */}
        <div className="form-row">
          <button type="button" className="button" disabled={!count} onClick={() => void exportFile('json')}>
            {t('browse:subs.exportJson')}
          </button>
        </div>
        <div className="form-row">
          <button type="button" className="button" disabled={!count} onClick={() => void exportFile('text')}>
            {t('browse:subs.exportText')}
          </button>
        </div>
        <div className="form-row">
          <p className="form-note">{t('data.importNote')}</p>
        </div>
      </FormSection>

      <FormSection title={t('data.folderSection')}>
        <ValueRow label={t('data.folder')} value={state.folder} selectable />
        <div className="form-row">
          <button type="button" className="button" onClick={() => window.lurk.data.showInFolder({ kind: 'library' })}>
            {showInFolderLabel(t)}
          </button>
        </div>
      </FormSection>

      <section className="form-section">
        <div className="form-group">
          <div className="form-row">
            <button
              type="button"
              className="button button-destructive"
              disabled={!count || state.libraryBlocked}
              onClick={() => void removeAll()}
            >
              {t('data.removeAll')}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

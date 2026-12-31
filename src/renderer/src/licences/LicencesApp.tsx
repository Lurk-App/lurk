// The window "Lizenzen …": what holds for Lurk on top, below it one of three texts – Lurk's own licence, the
// notices of everything from others in it, and Electron's licence. They are built into the page, so none can be
// missing. Chromium's page is too large for that and opens in a window of its own (src/main/licences.ts). The
// macOS app has no such window.

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Scale } from 'lucide-react';
import electronLicence from 'electron/LICENSE?raw';
import lurkLicence from '../../../../LICENSE?raw';
import notices from '../../../../THIRD_PARTY_NOTICES.txt?raw';
import { Intro, Segmented } from '../components';
import './licences.css';

export const parts = ['lurk', 'components', 'electron'] as const;
export type Part = (typeof parts)[number];

const texts: Record<Part, string> = { lurk: lurkLicence, components: notices, electron: electronLicence };

/** Where a part leads on to; the main process knows the address. */
const actions: Partial<Record<Part, { label: string; onClick: () => void }>> = {
  lurk: { label: 'lurk.source', onClick: () => window.lurk.licences.openSource() },
  electron: { label: 'electron.chromium', onClick: () => window.lurk.licences.openChromium() },
};

export function LicencesApp() {
  const { t } = useTranslation('licences');
  const [part, setPart] = useState<Part>('lurk');

  // The window's title bar, as the main process named it (the page would otherwise say "Lurk").
  useEffect(() => {
    document.title = t('title');
  }, [t]);

  return (
    <div className="licences-window">
      <header className="licences-head">
        <Intro icon={Scale} title={t('title')} text={t('intro')} />
      </header>
      <main className="licences-body">
        <div className="licences-choice">
          <Segmented<Part>
            options={parts}
            value={part}
            label={t('choice')}
            title={(option) => t(`${option}.name`)}
            onChange={setPart}
          />
        </div>
        {/* New elements for each part: its text starts at the top, and no button is handed on to the next. */}
        <LicencePart key={part} part={part} />
      </main>
    </div>
  );
}

/** A part's note, with its button if it leads on, over its text word for word. */
export function LicencePart({ part }: { part: Part }) {
  const { t } = useTranslation('licences');
  const action = actions[part];
  return (
    <div className="licences-part">
      <div className="licences-lead">
        <p className="licences-note">{t(`${part}.note`)}</p>
        {action ? (
          <button type="button" className="button" onClick={action.onClick}>
            {t(action.label)}
          </button>
        ) : null}
      </div>
      {/* A Tab stop of its own, so that the keyboard can scroll it. The texts are English in every language. */}
      <pre
        className="licences-text"
        role="region"
        tabIndex={0}
        aria-label={t('textLabel', { name: t(`${part}.name`) })}
        lang="en"
      >
        {texts[part]}
      </pre>
    </div>
  );
}

// "Über Lurk": the system's own panel (a dialog on Windows and Linux), with the notice that Lurk is
// unofficial, its licence and that there is no warranty. The macOS app has its notice in the same line, from
// its Info.plist.

import { app, type AboutPanelOptionsOptions } from 'electron';
import { menuText } from './i18n';

/** What the panel says. The fields are those all three systems show; `credits`, say, is missing on Linux. */
export function aboutOptions(): AboutPanelOptionsOptions {
  return {
    applicationName: app.getName(),
    applicationVersion: app.getVersion(),
    // macOS alone: the build number it adds in brackets. Lurk has none, and the system would take its
    // own from the app's bundle ("Version 0.1.0 (0.1.0)"); empty leaves it out.
    version: '',
    copyright: `${menuText('aboutNotice')}\nCopyright © Lurk contributors\n${menuText('aboutLicence')}`,
  };
}

/** Once, before the menu is there that opens the panel. */
export function describeApp(): void {
  app.setAboutPanelOptions(aboutOptions());
}

// Loaded into Lurk before its own code (electron -r, see licences.spec.ts): the system's language is the one that
// --tour-language names. Otherwise a tour sees Lurk only in the language of the computer it runs on.

import { app } from 'electron';

const language = app.commandLine.getSwitchValue('tour-language');
app.getPreferredSystemLanguages = () => [language];

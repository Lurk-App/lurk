// Loaded into Lurk before its own code (electron -r, see shell.spec.ts): Lurk is started once more while
// it is still starting. Electron then emits 'second-instance' before 'ready' now and then; here it comes
// every time, as soon as Lurk listens for it.

import { app, dialog } from 'electron';

const seen = (globalThis.tourEarlyStart = { sent: 0, errors: [] });
// What went wrong in the main process, instead of Electron's box, which waits for a click.
dialog.showErrorBox = (_title, text) => void seen.errors.push(text);

app.on('newListener', (event) => {
  if (event !== 'second-instance') return;
  process.nextTick(() => {
    seen.sent += 1;
    app.emit('second-instance');
  });
});

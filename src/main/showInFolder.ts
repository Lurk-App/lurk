// "Im Finder zeigen" (Windows: Explorer, Linux: file manager): shows one of Lurk's own files where it
// lies. A page names what to show (shared/dataFiles.ts, FolderTarget); the path comes from here alone.

import { app, shell } from 'electron';
import { existsSync } from 'node:fs';
import type { FolderTarget } from '@shared/dataFiles';
import { dataNotices } from './dataNotices';
import { libraryStore } from './libraryStore';

async function pathOf(target: FolderTarget): Promise<string | null> {
  switch (target.kind) {
    case 'library':
      // As on macOS: the file shown holds what the windows show.
      await libraryStore.saveNow();
      return libraryStore.path;
    case 'notice':
      return dataNotices.firstPath();
  }
}

export async function showInFolder(target: FolderTarget): Promise<void> {
  const file = await pathOf(target);
  if (file && existsSync(file)) {
    shell.showItemInFolder(file);
    return;
  }
  // No such file (it could not be written, or somebody moved it): the folder itself.
  const failure = await shell.openPath(app.getPath('userData'));
  if (failure) console.error('Could not open the data folder', failure);
}

import { applyPatch, normalizeSettings, readSettings, type Settings } from '@shared/settings';
import { DataFile } from './dataFile';

type Listener = (settings: Settings) => void;

/** settings.json in the data folder: read once at start, written on every change (dataFile.ts). */
class SettingsStore {
  private readonly file = new DataFile('settings');
  private current: Settings | null = null;
  private listeners = new Set<Listener>();

  get(): Settings {
    // No file yet, or none that could be used: the defaults – "Wiedergabeverlauf speichern" on among
    // them. What Lurk does then is decided here and nowhere else.
    this.current ??= this.file.read(readSettings) ?? normalizeSettings({});
    return this.current;
  }

  update(patch: unknown): Settings {
    this.current = applyPatch(this.get(), patch);
    this.file.save(`${JSON.stringify(this.current, null, 2)}\n`);
    for (const listener of this.listeners) listener(this.current);
    return this.current;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The last save of settings.json failed: what changed since is only in memory. */
  get failing(): boolean {
    return this.file.failing;
  }

  /** Waits for the last write (the app is quitting, or somebody waits to hear whether it worked). */
  flush(): Promise<void> {
    return this.file.flush();
  }

  /** The same before it returns (the end of a Windows session). */
  flushSync(): void {
    this.file.saveSync();
  }
}

export const settingsStore = new SettingsStore();

// library.json in the data folder: the subscriptions, the history, the positions in videos and the
// watch time. Read once at start, written a moment after a change (positions arrive every 10 s while a
// video plays; watch time every 5 s: the settings window hears it at once, the other windows and the
// file every 30 s, as the macOS app saves it). What happens to a file that cannot be used: dataFile.ts.
// The settings "Wiedergabeverlauf speichern" and "Position in Videos merken" decide what is kept.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  addToHistory,
  addWatchTime,
  normalizeLibrary,
  positionToKeep,
  readLibrary,
  resumeAt,
  type HistoryRecord,
  type LibraryState,
} from '@shared/library';
import type { ChannelRef } from '@shared/models';
import { addSubscriptions, updateFromStatuses, type ChannelStatus } from '@shared/subscriptions';
import { DataFile, type Copies, type CopiesDeleted } from './dataFile';
import { settingsStore } from './settingsStore';

type Listener = (state: LibraryState) => void;
type WatchListener = (watchTime: Record<string, number>) => void;

const saveDelayMs = 1500;
/** Watch time is gathered this long before it is written and shared with every window (the macOS app saves it every 30 s). */
const watchTimeDelayMs = 30_000;

class LibraryStore {
  private readonly file = new DataFile('library');
  private current: LibraryState | null = null;
  private listeners = new Set<Listener>();
  private watchListeners = new Set<WatchListener>();
  private timer: NodeJS.Timeout | undefined;
  private watchTimer: NodeJS.Timeout | undefined;

  get(): LibraryState {
    // No file yet, or none that could be used: start empty.
    this.current ??= this.file.read(readLibrary) ?? normalizeLibrary({});
    return this.current;
  }

  /** library.json is there and could not be read: changes hold until Lurk quits and are not saved. */
  get blocked(): boolean {
    this.get();
    return this.file.blocked;
  }

  /** The last save of library.json failed: what changed since is only in memory. */
  get failing(): boolean {
    return this.file.failing;
  }

  get path(): string {
    return this.file.path;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Watch time as it is counted, every few seconds while a stream plays. */
  onWatchTime(listener: WatchListener): () => void {
    this.watchListeners.add(listener);
    return () => this.watchListeners.delete(listener);
  }

  isSubscribed(id: string): boolean {
    return this.get().subscriptions.some((entry) => entry.id === id);
  }

  /** Adds channels not yet subscribed; how many were added. */
  subscribe(channels: ChannelRef[]): number {
    const state = this.get();
    const { list, added } = addSubscriptions(state.subscriptions, channels);
    if (added) this.change({ ...state, subscriptions: list });
    return added;
  }

  unsubscribe(id: string): void {
    const state = this.get();
    if (state.subscriptions.some((entry) => entry.id === id))
      this.change({ ...state, subscriptions: state.subscriptions.filter((entry) => entry.id !== id) });
  }

  /** "Alle Abos entfernen": history, positions and watch time stay, as on macOS. */
  removeAllSubscriptions(): void {
    const state = this.get();
    if (state.subscriptions.length) this.change({ ...state, subscriptions: [] });
  }

  /** Renamed channels and new avatars from the live status. */
  updateChannels(statuses: ChannelStatus[]): void {
    const state = this.get();
    const list = updateFromStatuses(state.subscriptions, statuses);
    if (list) this.change({ ...state, subscriptions: list });
  }

  record(entry: HistoryRecord): void {
    if (!settingsStore.get().privacy.saveHistory) return;
    const state = this.get();
    this.change({
      ...state,
      history: addToHistory(state.history, { ...entry, id: randomUUID(), watchedAt: new Date().toISOString() }),
    });
  }

  remove(id: string): void {
    const state = this.get();
    if (state.history.some((entry) => entry.id === id))
      this.change({ ...state, history: state.history.filter((entry) => entry.id !== id) });
  }

  /** The copies of library.json an old history can still stand in (dataFile.ts). */
  copies(): Copies {
    this.get();
    return this.file.copies();
  }

  /**
   * "Verlauf löschen": empties the history, writes library.json at once, and only when that succeeded
   * deletes these copies of it: whoever deletes the history does not want it to stand there.
   */
  async clearHistory(copies: readonly string[] = []): Promise<CopiesDeleted> {
    this.change({ ...this.get(), history: [] });
    clearTimeout(this.timer);
    this.timer = undefined;
    const result = await this.file.saveAndDeleteCopies(this.json(), copies);
    // The windows ask again whether there are copies.
    this.notify();
    return result;
  }

  saveProgress(videoId: string, seconds: number, duration: number | null): void {
    if (!settingsStore.get().privacy.rememberPosition) return;
    const position = positionToKeep(seconds, duration);
    if (position === null) return;
    const state = this.get();
    if (state.progress[videoId] === position) return;
    this.change({ ...state, progress: { ...state.progress, [videoId]: position } });
  }

  resumePosition(videoId: string, duration: number | null): number | null {
    if (!settingsStore.get().privacy.rememberPosition) return null;
    return resumeAt(this.get().progress[videoId], duration);
  }

  clearProgress(): void {
    this.change({ ...this.get(), progress: {} });
  }

  /** Seconds of real playback of a channel; written and shared with every window in 30-second bundles. */
  addWatchTime(id: string, seconds: number): void {
    const state = this.get();
    this.current = { ...state, watchTime: addWatchTime(state.watchTime, id, seconds) };
    for (const listener of this.watchListeners) listener(this.current.watchTime);
    if (this.watchTimer) return;
    this.watchTimer = setTimeout(() => {
      this.watchTimer = undefined;
      this.change(this.get());
    }, watchTimeDelayMs);
  }

  resetWatchTime(): void {
    clearTimeout(this.watchTimer);
    this.watchTimer = undefined;
    this.change({ ...this.get(), watchTime: {} });
  }

  /** Writes what is pending at once (the app is quitting, or somebody waits to hear whether it is saved). */
  async flush(): Promise<void> {
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = undefined;
      this.change(this.get());
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.save();
    }
    await this.file.flush();
  }

  /** The same before it returns (the end of a Windows session). */
  flushSync(): void {
    const changed = this.timer !== undefined || this.watchTimer !== undefined;
    clearTimeout(this.timer);
    clearTimeout(this.watchTimer);
    this.timer = undefined;
    this.watchTimer = undefined;
    if (changed) this.file.saveSync(this.json());
    else this.file.saveSync();
  }

  /**
   * Brings library.json up to date, and writes it where there is none yet, so that there is a file to
   * show. Never rejects; while the file is blocked it writes nothing.
   */
  async saveNow(): Promise<void> {
    await this.flush();
    if (this.blocked || existsSync(this.path)) return;
    this.save();
    await this.file.flush();
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this.get());
  }

  private change(next: LibraryState) {
    this.current = next;
    this.notify();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.save();
    }, saveDelayMs);
  }

  private json(): string {
    return `${JSON.stringify(this.get(), null, 2)}\n`;
  }

  private save(): void {
    this.file.save(this.json());
  }
}

export const libraryStore = new LibraryStore();

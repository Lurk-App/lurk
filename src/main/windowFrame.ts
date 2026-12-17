// window.json in the data folder: where the windows were left (shared/windowFrame.ts says where they
// open). Written a moment after a window came to rest, when it closes, and when Lurk quits. Not part of
// settings.json, whose changes go to every window. It holds nothing anybody would miss: a broken one is
// written over, without a copy or a notice.

import { app, screen, type BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Platform } from '@shared/ipc';
import { maximizedFrame, readFrames, type Area, type WindowFrame, type WindowFrames } from '@shared/windowFrame';
import { writeFileAtomic, writeFileAtomicSync } from './files';

type FramedWindow = keyof WindowFrames;

const saveDelayMs = 500;

/** What the displays there are now leave to windows. */
export const workAreas = (): Area[] => screen.getAllDisplays().map((display) => display.workArea);

class WindowFrameStore {
  private current: WindowFrames | null = null;
  /** The last frame each window had while it was not maximised. */
  private readonly normal = new Map<FramedWindow, WindowFrame>();
  /** Windows that moved a moment ago: their frame is taken once they rest. */
  private readonly moving = new Map<FramedWindow, { timer: NodeJS.Timeout; take: () => void }>();
  private writing: Promise<void> = Promise.resolve();
  /** The newest text handed to a write; an older one on its way is not put in place any more. */
  private wanted: string | null = null;
  /** What the file holds, as far as Lurk knows. */
  private onDisk: string | null = null;

  /** Where the window was left: in this session (closed and opened again), else what the file says. */
  get(name: FramedWindow): WindowFrame | null {
    return this.frames()[name];
  }

  /** Remembers where the window is from now on. Called before it is shown. */
  watch(window: BrowserWindow, name: FramedWindow): void {
    const take = () => this.take(window, name);
    const settle = () => {
      clearTimeout(this.moving.get(name)?.timer);
      this.moving.set(name, { timer: setTimeout(() => this.settle(name), saveDelayMs), take });
    };
    // Before it is maximised for the first time: the frame it then goes back to.
    window.once('ready-to-show', take);
    window.on('resize', settle);
    window.on('move', settle);
    window.on('maximize', settle);
    window.on('unmaximize', settle);
    window.on('leave-full-screen', settle);
    // What moved it was the way into fullscreen.
    window.on('enter-full-screen', () => this.forget(name));
    window.on('close', () => {
      this.forget(name);
      take();
      this.save();
    });
  }

  /** Takes and writes what is pending (the app is quitting). Never rejects. */
  async flush(): Promise<void> {
    this.settleAll();
    await this.writing;
  }

  /** The same before it returns (the end of a Windows session). */
  flushSync(): void {
    this.settleAll();
    const text = this.json();
    if (text === this.onDisk) return;
    const onItsWay = this.wanted === text;
    this.wanted = text;
    try {
      writeFileAtomicSync(this.path, text);
      this.onDisk = text;
    } catch (error) {
      console.error('Could not save window.json', error);
      if (!onItsWay) this.wanted = null;
    }
  }

  private get path(): string {
    return path.join(app.getPath('userData'), 'window.json');
  }

  private frames(): WindowFrames {
    if (!this.current) {
      try {
        this.onDisk = readFileSync(this.path, 'utf8');
      } catch {
        // None yet, or not readable: the windows open as they do at first.
      }
      this.current = readFrames(this.onDisk ?? '');
    }
    return this.current;
  }

  /** Where the window is now. Never its fullscreen frame, and none while it is minimised. */
  private take(window: BrowserWindow, name: FramedWindow): void {
    if (window.isDestroyed() || window.isFullScreen() || window.isMinimized()) return;
    const platform = process.platform as Platform;
    if (platform !== 'darwin' && window.isMaximized()) {
      const normal = this.normal.get(name);
      const display = screen.getDisplayMatching(window.getBounds()).workArea;
      if (normal) this.keep(name, maximizedFrame(normal, display, workAreas(), platform));
      return;
    }
    const [x = 0, y = 0] = window.getPosition();
    const [width = 0, height = 0] = window.getContentSize();
    const frame = { x, y, width, height, maximized: false };
    this.normal.set(name, frame);
    this.keep(name, frame);
  }

  private keep(name: FramedWindow, frame: WindowFrame): void {
    this.current = { ...this.frames(), [name]: frame };
  }

  private forget(name: FramedWindow): void {
    clearTimeout(this.moving.get(name)?.timer);
    this.moving.delete(name);
  }

  private settle(name: FramedWindow): void {
    const take = this.moving.get(name)?.take;
    this.forget(name);
    take?.();
    this.save();
  }

  private settleAll(): void {
    for (const name of [...this.moving.keys()]) this.settle(name);
  }

  private json(): string {
    return `${JSON.stringify(this.frames(), null, 2)}\n`;
  }

  private save(): void {
    const text = this.json();
    if (text === (this.wanted ?? this.onDisk)) return;
    this.wanted = text;
    this.writing = this.writing.then(async () => {
      if (text !== this.wanted) return;
      try {
        await writeFileAtomic(this.path, text, () => text === this.wanted);
        if (text === this.wanted) this.onDisk = text;
      } catch (error) {
        // flushSync() was faster (and took its temporary file away), or there is a newer one to write.
        if (text !== this.wanted || text === this.onDisk) return;
        console.error('Could not save window.json', error);
        // The same frame is tried again when the window closes.
        this.wanted = null;
      }
    });
  }
}

export const windowFrames = new WindowFrameStore();

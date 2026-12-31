// Windows that are only their options, their events and what they were told.

import { EventEmitter } from 'node:events';
import type { BrowserWindowConstructorOptions } from 'electron';

export class FakeWindow extends EventEmitter {
  url = '';
  minimized = false;
  /** How it was brought to the front, in order. */
  calls: string[] = [];
  /** Channel and value of every message to its page. */
  sent: unknown[][] = [];
  private destroyed = false;
  /** It closes: its page is gone, and 'closed' is still to come. */
  pageGone = false;
  readonly webContents = Object.assign(new EventEmitter(), {
    send: (...message: unknown[]) => void this.sent.push(message),
    isDestroyed: () => this.destroyed || this.pageGone,
  });

  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
  }
  isMinimized = () => this.minimized;
  isDestroyed = () => this.destroyed;
  restore(): void {
    this.minimized = false;
    this.calls.push('restore');
  }
  focus = () => void this.calls.push('focus');
  setBackgroundColor = () => undefined;
  loadURL = async (url: string) => void (this.url = url);
  close(): void {
    this.destroyed = true;
    this.emit('closed');
  }
}

/** Electron's BrowserWindow, whose windows are kept in `windows`. */
export function fakeWindows(windows: FakeWindow[]) {
  return class extends FakeWindow {
    static getAllWindows = () => windows.filter((window) => !window.isDestroyed());
    static fromWebContents = (contents: unknown) => windows.find((window) => window.webContents === contents) ?? null;
    constructor(options: BrowserWindowConstructorOptions) {
      super(options);
      windows.push(this);
    }
  };
}

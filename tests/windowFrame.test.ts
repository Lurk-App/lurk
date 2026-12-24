// Where the windows open: the rule for a saved place and the displays there are now, and how window.json
// is kept (with real files, and windows that are only their events and answers).

import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  maximizedFrame,
  placeWindow,
  readFrames,
  type Area,
  type WindowFrame,
  type WindowShape,
} from '../src/shared/windowFrame';

const electron = vi.hoisted(() => ({ folder: '', workAreas: [] as Area[] }));
vi.mock('electron', () => {
  const displays = () => electron.workAreas.map((workArea) => ({ workArea }));
  const shared = (a: Area, b: Area) =>
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return {
    app: { getPath: () => electron.folder },
    screen: {
      getAllDisplays: displays,
      // The display that holds most of it, as Electron says.
      getDisplayMatching: (bounds: Area) =>
        displays().reduce((best, next) =>
          shared(bounds, next.workArea) > shared(bounds, best.workArea) ? next : best,
        ),
    },
  };
});

const main: WindowShape = { initial: { width: 1360, height: 860 }, smallest: { width: 980, height: 620 } };
const settings: WindowShape = { initial: { width: 600, height: 560 } };
/** A large display, a smaller one left of it and a little higher, as macOS and Windows number them. */
const primary: Area = { x: 0, y: 25, width: 1920, height: 1055 };
const left: Area = { x: -1440, y: -100, width: 1440, height: 875 };
const both = [primary, left];
const frame = (x: number, y: number, width: number, height: number, maximized = false): WindowFrame => ({
  x,
  y,
  width,
  height,
  maximized,
});

describe('placeWindow', () => {
  it('opens as at first when nothing was kept: at most 1360 × 860, 40 px smaller than the screen, centred', () => {
    expect(placeWindow(main, null, both, primary, 'darwin')).toEqual({ width: 1360, height: 860, maximize: false });
    const small = { x: 0, y: 0, width: 1024, height: 728 };
    expect(placeWindow(main, null, [small], small, 'win32')).toEqual({ width: 984, height: 688, maximize: false });
    const tiny = { x: 0, y: 0, width: 800, height: 600 };
    expect(placeWindow(main, null, [tiny], tiny, 'linux')).toEqual({ width: 980, height: 620, maximize: false });
  });

  it('puts the window back, on any display', () => {
    for (const saved of [frame(200, 100, 1200, 700), frame(-1300, -50, 1000, 640), frame(0, 25, 1920, 1055)])
      expect(placeWindow(main, saved, both, primary, 'darwin')).toEqual({
        x: saved.x,
        y: saved.y,
        width: saved.width,
        height: saved.height,
        maximize: false,
      });
  });

  it('leaves a window partly off the screen where somebody put it, while its title bar can be reached', () => {
    for (const [x, y] of [
      [1820, 400], // 100 px at the right
      [-900, 500], // 100 px at the left (one display)
      [300, 1064], // the upper half of the title bar above the taskbar
      [300, 9], // its lower half under the menu bar
    ] as const)
      expect(placeWindow(main, frame(x, y, 1000, 700), [primary], primary, 'win32')).toMatchObject({ x, y });
  });

  it('centres it on the main display when its place is out of reach, with its size', () => {
    for (const [x, y] of [
      [-1300, -50], // the display at the left is gone
      [1821, 400],
      [-901, 500],
      [300, 1065],
      [300, 8],
      [300, 5000],
    ] as const)
      expect(placeWindow(main, frame(x, y, 1000, 700), [primary], primary, 'darwin')).toEqual({
        width: 1000,
        height: 700,
        maximize: false,
      });
  });

  it('makes a window that no longer fits its display smaller and centres it there', () => {
    const saved = frame(-1300, -50, 1600, 800);
    expect(placeWindow(main, saved, both, primary, 'darwin')).toEqual({
      width: 1400,
      height: 800,
      x: -1420,
      y: -63,
      maximize: false,
    });
    // Windows and Linux: the title bar comes on top of the content.
    expect(placeWindow(main, { ...saved, height: 900 }, both, primary, 'win32')).toEqual({
      width: 1400,
      height: 835,
      x: -1420,
      y: -100,
      maximize: false,
    });
    // The display is gone, too: the main one decides.
    expect(placeWindow(main, frame(5000, 0, 3000, 2000), both, primary, 'darwin')).toEqual({
      width: 1880,
      height: 1015,
      maximize: false,
    });
  });

  it('never opens smaller than the window may get', () => {
    expect(placeWindow(main, frame(50, 60, 300, 200), both, primary, 'linux')).toEqual({
      width: 980,
      height: 620,
      x: 50,
      y: 60,
      maximize: false,
    });
  });

  it('belongs to the display that shows most of its title bar', () => {
    // 900 px wide on the left display, which is too small for it; 700 on the right one.
    expect(placeWindow(main, frame(-900, 100, 1600, 900), both, primary, 'darwin')).toMatchObject({
      width: 1400,
      x: -1420,
    });
    expect(placeWindow(main, frame(-700, 100, 1600, 900), both, primary, 'darwin')).toMatchObject({
      width: 1600,
      x: -700,
    });
  });

  it('takes 0,0 on Linux for "unknown" (Wayland), elsewhere for the corner', () => {
    const area = { x: 0, y: 0, width: 1920, height: 1040 };
    const saved = frame(0, 0, 1100, 700);
    expect(placeWindow(main, saved, [area], area, 'linux')).toEqual({ width: 1100, height: 700, maximize: false });
    expect(placeWindow(main, saved, [area], area, 'win32')).toMatchObject({ x: 0, y: 0 });
    expect(placeWindow(main, { ...saved, y: 1 }, [area], area, 'linux')).toMatchObject({ x: 0, y: 1 });
  });

  it('maximises again on Windows and Linux, on the same display; macOS has only the frame', () => {
    const saved = frame(-1300, -50, 1000, 640, true);
    const place = { x: -1300, y: -50, width: 1000, height: 640 };
    expect(placeWindow(main, saved, both, primary, 'win32')).toEqual({ ...place, maximize: true });
    expect(placeWindow(main, saved, both, primary, 'linux')).toEqual({ ...place, maximize: true });
    expect(placeWindow(main, saved, both, primary, 'darwin')).toEqual({ ...place, maximize: false });
  });

  it('keeps the size of a fixed window, whatever was kept and however small the screen', () => {
    const low = { x: 0, y: 0, width: 1280, height: 500 };
    expect(placeWindow(settings, null, [low], low, 'darwin')).toEqual({ width: 600, height: 560, maximize: false });
    expect(placeWindow(settings, frame(40, 50, 5000, 10, true), [low], low, 'win32')).toEqual({
      width: 600,
      height: 560,
      x: 40,
      y: 50,
      maximize: false,
    });
  });
});

describe('maximizedFrame', () => {
  it('keeps the frame the window goes back to while that is on the display it fills', () => {
    for (const [normal, display] of [
      [frame(200, 100, 1200, 700), primary],
      [frame(-1300, -50, 1000, 640), left],
      // Partly on both: on the one that shows most of the title bar.
      [frame(-300, 100, 1000, 640), primary],
      [frame(-700, 100, 1000, 640), left],
    ] as const)
      expect(maximizedFrame(normal, display, both, 'win32')).toEqual({ ...normal, maximized: true });
  });

  it('puts it in the middle of the display the window fills when it was on another one', () => {
    expect(maximizedFrame(frame(100, 80, 1200, 700), left, both, 'win32')).toEqual(frame(-1320, -33, 1200, 700, true));
    expect(maximizedFrame(frame(-700, 100, 1000, 640), primary, both, 'linux')).toEqual(
      frame(460, 212, 1000, 640, true),
    );
    // Its title bar was out of reach: at the next start, too, it is maximised where it was.
    expect(maximizedFrame(frame(-1300, 900, 1000, 640), left, both, 'win32')).toEqual(
      frame(-1220, -3, 1000, 640, true),
    );
  });

  it('goes by the display that holds most of the frame, not by its title bar', () => {
    // Its title bar is on the upper display, 480 of its 700 px height are on the lower one.
    const upper = { x: 0, y: 0, width: 1920, height: 1040 };
    const lower = { x: 0, y: 1080, width: 1920, height: 1040 };
    const two = [upper, lower];
    const across = frame(300, 860, 1000, 700);
    expect(maximizedFrame(across, lower, two, 'win32')).toEqual({ ...across, maximized: true });
    expect(placeWindow(main, { ...across, maximized: true }, two, upper, 'win32')).toMatchObject({ x: 300, y: 860 });
    // Left on the upper one, where its title bar is: Windows would maximise it on the lower one.
    const kept = maximizedFrame(across, upper, two, 'win32');
    expect(kept).toEqual(frame(460, 150, 1000, 700, true));
    expect(maximizedFrame(kept, upper, two, 'win32')).toEqual(kept);
  });

  it('does not keep a frame that would open on the display of its title bar, as it is too large for it', () => {
    // 560 px of its height on the low display above, 900 on the one below.
    const low = { x: 0, y: 0, width: 1280, height: 680 };
    const below = { x: 0, y: 720, width: 1920, height: 1040 };
    const tall = frame(100, 120, 1100, 1500);
    expect(placeWindow(main, { ...tall, maximized: true }, [low, below], low, 'win32')).toMatchObject({ x: 90, y: 0 });
    expect(maximizedFrame(tall, below, [low, below], 'win32')).toEqual(frame(410, 720, 1100, 1000, true));
  });

  it('makes it fit a smaller display, as opening there would', () => {
    const kept = maximizedFrame(frame(10, 40, 1900, 1000), left, both, 'win32');
    expect(kept).toEqual(frame(-1420, -100, 1400, 835, true));
    // Far narrower than the window was, with a wide neighbour: it still opens there.
    const narrow = { x: 1920, y: 0, width: 1080, height: 1880 };
    const beside = maximizedFrame(frame(-1400, -50, 3300, 800), narrow, [left, primary, narrow], 'win32');
    expect(beside).toEqual(frame(1940, 520, 1040, 800, true));
    expect(placeWindow(main, beside, [left, primary, narrow], primary, 'win32')).toEqual({
      x: 1940,
      y: 520,
      width: 1040,
      height: 800,
      maximize: true,
    });
  });

  it('leaves 0,0 on Linux alone: Wayland says nothing about the place', () => {
    const areas = [{ x: 0, y: 32, width: 1920, height: 1048 }, left];
    expect(maximizedFrame(frame(0, 0, 1100, 700), areas[0]!, areas, 'linux')).toEqual(frame(0, 0, 1100, 700, true));
  });
});

describe('readFrames', () => {
  it('reads what Lurk writes', () => {
    const frames = { main: frame(-5, 25, 1200, 700, true), settings: frame(1, 2, 600, 560) };
    expect(readFrames(JSON.stringify(frames))).toEqual(frames);
  });

  it('takes everything else for nothing kept', () => {
    const nothing = { main: null, settings: null };
    for (const text of ['', '{"main":', 'null', '[]', '7', '{"main":[1,2,3,4]}', '{"main":"left"}'])
      expect(readFrames(text), text).toEqual(nothing);
    for (const broken of [{ x: '1' }, { y: null }, { width: 0 }, { height: -5 }, { x: 1.5 }, { width: 1e300 }])
      expect(
        readFrames(JSON.stringify({ main: { ...frame(1, 2, 1000, 700), ...broken } })),
        JSON.stringify(broken),
      ).toEqual(nothing);
    // One broken window does not cost the other its place.
    expect(readFrames(JSON.stringify({ main: 3, settings: { ...frame(1, 2, 600, 560), maximized: 'yes' } }))).toEqual({
      main: null,
      settings: frame(1, 2, 600, 560),
    });
  });
});

describe('window.json', () => {
  /** A window as the store sees it. */
  class FakeWindow extends EventEmitter {
    state = { destroyed: false, fullScreen: false, minimized: false, maximized: false };
    constructor(public place = frame(100, 80, 1200, 700)) {
      super();
    }
    isDestroyed = () => this.state.destroyed;
    isFullScreen = () => this.state.fullScreen;
    isMinimized = () => this.state.minimized;
    isMaximized = () => this.state.maximized;
    getPosition = () => [this.place.x, this.place.y];
    getContentSize = () => [this.place.width, this.place.height];
    getBounds = (): Area => this.place;
    /** Fills a display: Windows lets the window's edges reach 8 px past it. */
    maximizeOn(area: Area) {
      this.state.maximized = true;
      this.place = frame(area.x - 8, area.y - 8, area.width + 16, area.height + 16);
      this.emit('move');
      this.emit('maximize');
    }
    moveTo(x: number, y: number) {
      this.place = { ...this.place, x, y };
      this.emit('move');
    }
  }
  const file = () => path.join(electron.folder, 'window.json');
  const stored = () => readFrames(readFileSync(file(), 'utf8'));
  const platform = process.platform;
  const on = (name: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: name });

  /** Lurk starts: nothing is in memory, the data folder is as it was left. */
  async function start() {
    vi.resetModules();
    const store = (await import('../src/main/windowFrame')).windowFrames;
    stores.push(store);
    return store;
  }
  const stores: { flush(): Promise<void> }[] = [];
  async function open(place?: WindowFrame) {
    const store = await start();
    const window = new FakeWindow(place);
    store.watch(window as unknown as BrowserWindow, 'main');
    window.emit('ready-to-show');
    return { store, window };
  }

  beforeEach(() => {
    electron.folder = mkdtempSync(path.join(os.tmpdir(), 'lurk-frame-'));
    electron.workAreas = both;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    on('win32');
  });
  afterEach(async () => {
    vi.useRealTimers();
    // No write may still be on its way when its folder goes.
    for (const store of stores.splice(0)) await store.flush();
    vi.restoreAllMocks();
    on(platform);
    rmSync(electron.folder, { recursive: true, force: true });
  });

  it('is written half a second after a window came to rest, and read at the next start', async () => {
    const { store, window } = await open();
    for (let x = 101; x <= 110; x++) {
      window.moveTo(x, 90);
      vi.advanceTimersByTime(499);
    }
    await store['writing'];
    expect(existsSync(file())).toBe(false);
    vi.advanceTimersByTime(1);
    await store['writing'];
    expect(stored()).toEqual({ main: frame(110, 90, 1200, 700), settings: null });
    expect(readdirSync(electron.folder)).toEqual(['window.json']);
    expect((await start()).get('main')).toEqual(frame(110, 90, 1200, 700));
  });

  it('knows where a window was closed at once, for the next one of this session and for the disk', async () => {
    const { store, window } = await open();
    window.moveTo(300, 200);
    window.emit('close');
    window.state.destroyed = true;
    expect(store.get('main')).toEqual(frame(300, 200, 1200, 700));
    await store.flush();
    expect(stored().main).toEqual(frame(300, 200, 1200, 700));
  });

  it('never keeps the fullscreen or the minimised frame', async () => {
    const { store, window } = await open();
    window.moveTo(300, 200);
    vi.advanceTimersByTime(500);
    // Into fullscreen: macOS reports the growing window, then that it arrived.
    const before = window.place;
    window.place = frame(0, 0, 1920, 1080);
    window.emit('resize');
    vi.advanceTimersByTime(400);
    window.state.fullScreen = true;
    window.emit('enter-full-screen');
    vi.advanceTimersByTime(10_000);
    window.emit('resize');
    vi.advanceTimersByTime(10_000);
    window.emit('close');
    expect(store.get('main')).toEqual(before);
    // Back out of it and resized, then minimised (Windows puts a minimised window at -32000).
    window.state.fullScreen = false;
    window.place = frame(320, 220, 1100, 650);
    window.emit('leave-full-screen');
    vi.advanceTimersByTime(500);
    window.state.minimized = true;
    window.moveTo(-32000, -32000);
    vi.advanceTimersByTime(500);
    await store.flush();
    expect(stored().main).toEqual(frame(320, 220, 1100, 650));
  });

  it('keeps the frame a maximised window goes back to, also when it was maximised at once', async () => {
    const { store, window } = await open();
    window.state.maximized = true;
    window.place = frame(-8, -8, 1920, 1000);
    window.emit('maximize');
    window.emit('close');
    await store.flush();
    expect(stored().main).toEqual(frame(100, 80, 1200, 700, true));
    // The next start maximises it after its first frame is known, and nobody touches it.
    const next = await open(frame(100, 80, 1200, 700));
    next.window.state.maximized = true;
    next.window.place = frame(-8, -8, 1920, 1000);
    next.window.emit('resize');
    vi.advanceTimersByTime(500);
    expect(next.store.get('main')).toEqual(frame(100, 80, 1200, 700, true));
    next.window.state.maximized = false;
    next.window.place = frame(100, 80, 1200, 700);
    next.window.emit('unmaximize');
    vi.advanceTimersByTime(500);
    expect(next.store.get('main')).toEqual(frame(100, 80, 1200, 700));
  });

  /** Where the next start opens the main window. */
  const reopened = async () => placeWindow(main, (await start()).get('main'), both, primary, 'win32');

  it('maximised on another display within the half second after it was moved there, it comes back there', async () => {
    const { store, window } = await open();
    window.moveTo(-1200, 20);
    vi.advanceTimersByTime(300);
    window.maximizeOn(left);
    vi.advanceTimersByTime(500);
    await store.flush();
    expect(stored().main).toEqual(frame(-1320, -33, 1200, 700, true));
    expect(await reopened()).toEqual({ x: -1320, y: -33, width: 1200, height: 700, maximize: true });
  });

  it('taken to another display while it is maximised, it comes back there; and back again, where it was', async () => {
    const { store, window } = await open();
    window.maximizeOn(primary);
    vi.advanceTimersByTime(500);
    expect(store.get('main')).toEqual(frame(100, 80, 1200, 700, true));
    // Windows: Win+Shift+Arrow.
    window.maximizeOn(left);
    vi.advanceTimersByTime(500);
    await store.flush();
    expect(stored().main).toEqual(frame(-1320, -33, 1200, 700, true));
    expect(await reopened()).toEqual({ x: -1320, y: -33, width: 1200, height: 700, maximize: true });
    window.maximizeOn(primary);
    window.emit('close');
    expect(store.get('main')).toEqual(frame(100, 80, 1200, 700, true));
    // The next start fills the display again without a change to what is kept.
    const next = await open(frame(-1320, -33, 1200, 700));
    next.window.maximizeOn(left);
    vi.advanceTimersByTime(500);
    expect(next.store.get('main')).toEqual(frame(-1320, -33, 1200, 700, true));
  });

  it('takes a zoomed window on macOS for a frame like any other', async () => {
    on('darwin');
    const { store, window } = await open();
    window.state.maximized = true;
    window.place = frame(0, 25, 1920, 1055);
    window.emit('close');
    expect(store.get('main')).toEqual(frame(0, 25, 1920, 1055));
  });

  it('writes over a broken window.json, without a copy', async () => {
    writeFileSync(file(), '{"main":{"x":1');
    const { store, window } = await open();
    expect(store.get('settings')).toBeNull();
    window.emit('close');
    await store.flush();
    expect(readdirSync(electron.folder)).toEqual(['window.json']);
    expect(stored().main).toEqual(frame(100, 80, 1200, 700));
  });

  it('saves what is pending before it returns when the session ends', async () => {
    const { store, window } = await open();
    const other = new FakeWindow(frame(5, 6, 600, 560));
    store.watch(other as unknown as BrowserWindow, 'settings');
    window.moveTo(400, 300);
    other.moveTo(7, 8);
    store.flushSync();
    expect(stored()).toEqual({ main: frame(400, 300, 1200, 700), settings: frame(7, 8, 600, 560) });
    // The write that was on its way for the same frames changes nothing and complains about nothing.
    const complained = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await store.flush();
    expect(stored().main).toEqual(frame(400, 300, 1200, 700));
    expect(readdirSync(electron.folder)).toEqual(['window.json']);
    expect(complained).not.toHaveBeenCalled();
  });

  it('does not put an older frame back, nor complain, when the session ends during a write', async () => {
    const complained = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (let wait = 0; wait < 12; wait++) {
      const { store, window } = await open();
      window.moveTo(400 + wait, 300);
      vi.advanceTimersByTime(500);
      // The write of this frame has come more or less far when the next one is saved at once.
      for (let turn = 0; turn < wait; turn++) await new Promise((resolve) => setImmediate(resolve));
      window.moveTo(500 + wait, 300);
      store.flushSync();
      await store.flush();
      expect(stored().main).toEqual(frame(500 + wait, 300, 1200, 700));
      expect(readdirSync(electron.folder)).toEqual(['window.json']);
    }
    expect(complained).not.toHaveBeenCalled();
  });

  it('a save that failed is logged and tried again when the window closes', async () => {
    const complained = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // A folder in its place: no system renames a file onto it.
    mkdirSync(file());
    const { store, window } = await open();
    window.moveTo(400, 300);
    vi.advanceTimersByTime(500);
    vi.useRealTimers();
    await store.flush();
    expect(complained).toHaveBeenCalledTimes(1);
    rmSync(file(), { recursive: true });
    window.emit('close');
    await store.flush();
    expect(stored().main).toEqual(frame(400, 300, 1200, 700));
    expect(complained).toHaveBeenCalledTimes(1);
  });
});

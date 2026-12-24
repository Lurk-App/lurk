// Where a window opens: where it was left, as macOS does it for the native app – as long as that place
// can still be reached on the displays there are now. Pure; src/main/windowFrame.ts keeps the frames in
// window.json, and src/main/windows.ts opens the windows.

import { isPlainObject } from './dataFiles';
import type { Platform } from './ipc';

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `x` and `y`: the whole window's top left corner; `width` and `height`: its content's size. */
export interface WindowFrame extends Area {
  /** Windows and Linux: it filled its display. The frame is then the one it goes back to, on that display. */
  maximized: boolean;
}

/** window.json: the windows that come back to their place; null where nothing was kept yet. */
export interface WindowFrames {
  main: WindowFrame | null;
  settings: WindowFrame | null;
}

interface Size {
  width: number;
  height: number;
}

/** The content's size of a window at first, and how small it may get; without `smallest` it is fixed. */
export interface WindowShape {
  initial: Size;
  smallest?: Size;
}

export interface Placement extends Size {
  /** Left out: the system centres the window. */
  x?: number;
  y?: number;
  maximize: boolean;
}

/** What a window that had to be fitted leaves free of the screen; it holds the title bar, too. */
const margin = 40;
/** A window can be reached when this much of the strip at its top, where its title bar is, shows. */
const strip = { height: 32, shownWidth: 100, shownHeight: 16 };

function normalizeFrame(raw: unknown): WindowFrame | null {
  if (!isPlainObject(raw)) return null;
  const whole = (key: keyof Area) => (Number.isSafeInteger(raw[key]) ? (raw[key] as number) : null);
  const [x, y, width, height] = [whole('x'), whole('y'), whole('width'), whole('height')];
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) return null;
  return { x, y, width, height, maximized: raw['maximized'] === true };
}

/** The text of window.json. What cannot be used counts as nothing kept: there is nothing to lose. */
export function readFrames(text: string): WindowFrames {
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    // Broken: the next change writes a new one.
  }
  const kept = isPlainObject(raw) ? raw : {};
  return { main: normalizeFrame(kept['main']), settings: normalizeFrame(kept['settings']) };
}

/** Wayland reports 0,0 wherever a window is, and lets no program place it: there only the size counts. */
const placeUnknown = (frame: WindowFrame, platform: Platform) => platform === 'linux' && frame.x === 0 && frame.y === 0;

/** Width and height of what two areas share; 0 or less where they do not meet. */
function shared(a: Area, b: Area): Size {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  };
}

/** How much of the frame lies in a work area. */
function overlap(frame: Area, area: Area): number {
  const { width, height } = shared(frame, area);
  return Math.max(0, width) * Math.max(0, height);
}

/** How much of the frame's top strip lies in a work area; 0 when the title bar cannot be reached there. */
function shownStrip(frame: Area, area: Area): number {
  const { width, height } = shared({ ...frame, height: strip.height }, area);
  return width >= strip.shownWidth && height >= strip.shownHeight ? width * height : 0;
}

/** The work area with the largest share of the frame, or null when every share is 0. */
function largest(frame: Area, workAreas: readonly Area[], share: (frame: Area, area: Area) => number): Area | null {
  let best: Area | null = null;
  for (const area of workAreas) if (share(frame, area) > (best ? share(frame, best) : 0)) best = area;
  return best;
}

/** The work area that shows most of the frame's title bar, or null when it can be reached on none. */
const reachedArea = (frame: Area, workAreas: readonly Area[]) => largest(frame, workAreas, shownStrip);

/**
 * The work area that holds most of the frame: there the system maximises the window. Windows compares
 * whole displays, taskbar included, and this what the displays leave to windows: for a frame that two
 * displays share almost equally, or that lies mostly behind a taskbar, the answers can differ.
 */
const fullestArea = (frame: Area, workAreas: readonly Area[]) => largest(frame, workAreas, overlap);

const sameArea = (a: Area | null, b: Area) => a !== null && a.x === b.x && a.y === b.y;
const exceeds = (size: Size, area: Area) => size.width > area.width || size.height > area.height;

/** A length that does not fit leaves the margin free. */
const fitted = (length: number, room: number) => (length > room ? room - margin : length);

/** The corner of a window of this size in the middle of a work area, never above or left of it. */
function centredIn(area: Area, { width, height }: Size, platform: Platform): { x: number; y: number } {
  const titleBar = platform === 'darwin' ? 0 : margin;
  return {
    x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
    y: area.y + Math.max(0, Math.floor((area.height - height - titleBar) / 2)),
  };
}

/**
 * What is kept of a window that fills the display with the work area `display`: `normal`, the frame it
 * goes back to. Its place also decides on which display the window is maximised at the next start: on the
 * one that holds most of it. So a window that was taken to another one, maximised or just before, gets a
 * place in the middle of that one – as does one whose title bar is out of reach, or that placeWindow()
 * would fit to another display. A frame that is only too large for its display is kept: the next start
 * fits it and opens it on the same display.
 */
export function maximizedFrame(
  normal: WindowFrame,
  display: Area,
  workAreas: readonly Area[],
  platform: Platform,
): WindowFrame {
  const reached = reachedArea(normal, workAreas);
  const opensThere = reached !== null && (sameArea(reached, display) || !exceeds(normal, reached));
  const there = opensThere && sameArea(fullestArea(normal, workAreas), display);
  if (there || placeUnknown(normal, platform)) return { ...normal, maximized: true };
  const size = { width: fitted(normal.width, display.width), height: fitted(normal.height, display.height) };
  return { ...centredIn(display, size, platform), ...size, maximized: true };
}

/**
 * Where and how large a window opens. `workAreas`: what the displays leave to windows; `primary`: the
 * main display's.
 */
export function placeWindow(
  shape: WindowShape,
  saved: WindowFrame | null,
  workAreas: readonly Area[],
  primary: Area,
  platform: Platform,
): Placement {
  const position = saved && !placeUnknown(saved, platform) ? saved : null;
  const reached = position && reachedArea(position, workAreas);
  const area = reached ?? primary;

  const { initial, smallest } = shape;
  const tooLarge = saved !== null && exceeds(saved, area);
  const size = (along: keyof Size): number => {
    if (!smallest) return initial[along];
    const wanted = saved ? fitted(saved[along], area[along]) : Math.min(initial[along], area[along] - margin);
    return Math.max(smallest[along], wanted);
  };
  const width = size('width');
  const height = size('height');
  // On macOS a zoomed window is a frame like any other.
  const maximize = smallest !== undefined && saved?.maximized === true && platform !== 'darwin';

  // Its display is gone, or its title bar is out of reach.
  if (!position || !reached) return { width, height, maximize };
  // It fits: exactly where it was, also partly off the screen – somebody put it there.
  if (!smallest || !tooLarge) return { width, height, x: position.x, y: position.y, maximize };
  return { width, height, ...centredIn(area, { width, height }, platform), maximize };
}

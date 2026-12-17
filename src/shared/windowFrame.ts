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
  /** Windows and Linux: it filled the screen. The frame is then the one it goes back to. */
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

/** How much of the frame's top strip lies in a work area; 0 when the title bar cannot be reached there. */
function shownStrip(frame: Area, area: Area): number {
  const width = Math.min(frame.x + frame.width, area.x + area.width) - Math.max(frame.x, area.x);
  const height = Math.min(frame.y + strip.height, area.y + area.height) - Math.max(frame.y, area.y);
  return width >= strip.shownWidth && height >= strip.shownHeight ? width * height : 0;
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
  // Wayland reports 0,0 wherever a window is, and lets no program place it: only the size comes back.
  const position = saved && !(platform === 'linux' && saved.x === 0 && saved.y === 0) ? saved : null;
  let reached: Area | null = null;
  if (position) {
    for (const area of workAreas)
      if (shownStrip(position, area) > (reached ? shownStrip(position, reached) : 0)) reached = area;
  }
  const area = reached ?? primary;

  const { initial, smallest } = shape;
  const tooLarge = saved !== null && (saved.width > area.width || saved.height > area.height);
  const size = (along: keyof Size): number => {
    if (!smallest) return initial[along];
    const fitted = area[along] - margin;
    const wanted = saved ? (saved[along] > area[along] ? fitted : saved[along]) : Math.min(initial[along], fitted);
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
  const titleBar = platform === 'darwin' ? 0 : margin;
  return {
    width,
    height,
    x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
    y: area.y + Math.max(0, Math.floor((area.height - height - titleBar) / 2)),
    maximize,
  };
}

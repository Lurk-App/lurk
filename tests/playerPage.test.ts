// The player's page around the engine: what it does once a live stream is over, and what the next player of a
// target takes over. The page and React are the real ones; the engine, Twitch and the browser are stubs, the
// browser's elements hold children and text alone.

import i18next from 'i18next';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyTotals } from '@shared/blocker';
import type { ChannelDetails, PlayTarget } from '@shared/models';
import { defaultSettings } from '@shared/settings';
import { resources } from '../src/renderer/src/i18n';
import type { EngineCallbacks } from '../src/renderer/src/player/engine';
import { PlayerPage } from '../src/renderer/src/player/PlayerPage';

/** The engine of every session the page has opened, in order. */
const engines = vi.hoisted(
  () => [] as { callbacks: EngineCallbacks; started: boolean; options: unknown; destroyed: boolean }[],
);
vi.mock('../src/renderer/src/player/engine', () => ({
  PlayerEngine: class {
    started = false;
    options: unknown = null;
    destroyed = false;
    start = async (_target: unknown, options: unknown) => {
      this.started = true;
      this.options = options;
    };
    destroy = () => void (this.destroyed = true);
    setAdSwitch = () => undefined;
    constructor(
      _video: unknown,
      readonly callbacks: EngineCallbacks,
    ) {
      engines.push(this);
    }
  },
}));
vi.mock('../src/renderer/src/chat/ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../src/renderer/src/components/Popover', () => ({ Popover: () => null }));
vi.mock('../src/renderer/src/components/SubscribeButton', () => ({ SubscribeButton: () => null }));
vi.mock('../src/renderer/src/player/useRaids', () => ({ useRaids: () => ({ pending: null }) }));

class FakeNode extends EventTarget {
  private children: FakeNode[] = [];
  private parent: FakeNode | null = null;
  readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
  readonly style = { setProperty: () => undefined };
  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    public nodeValue = '',
  ) {
    super();
  }
  get tagName() {
    return this.nodeName;
  }
  get ownerDocument() {
    return document;
  }
  get textContent(): string {
    return this.nodeValue + this.children.map((child) => child.textContent).join('');
  }
  set textContent(value: string) {
    this.children = value ? [new FakeNode(3, '#text', value)] : [];
  }
  private label = '';
  setAttribute = (name: string, value: string) => {
    if (name === 'aria-label') this.label = value;
  };
  removeAttribute = () => undefined;
  focus = () => undefined;
  contains = () => false;
  appendChild = (node: FakeNode) => this.insertBefore(node, null);
  insertBefore = (node: FakeNode, before: FakeNode | null) => {
    node.parent?.removeChild(node);
    node.parent = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
  };
  removeChild = (node: FakeNode) => void (this.children = this.children.filter((child) => child !== node));
  /** It, or something in it, has that name for a screen reader. */
  names(label: string): boolean {
    return this.label === label || this.children.some((child) => child.names(label));
  }
  /** The button in it that says so. */
  button(label: string): FakeNode | undefined {
    if (this.nodeName === 'button' && this.textContent === label) return this;
    for (const child of this.children) {
      const found = child.button(label);
      if (found) return found;
    }
    return undefined;
  }
}

const fakeDocument = () =>
  Object.assign(new FakeNode(9, '#document'), {
    createElement: (name: string) => new FakeNode(1, name),
    createElementNS: (_namespace: string, name: string) => new FakeNode(1, name),
    createTextNode: (value: string) => new FakeNode(3, '#text', value),
    defaultView: globalThis,
  });

const text = resources.de.player;
const offline = text.offline.replace('{{name}}', 'Channel');
const viewers = resources.de.shell.search.viewers.replace('{{value}}', '7');

/** The channel as Twitch answers, with the broadcast that began then, or without a stream. */
const channel = (startedAt: string | null): ChannelDetails => ({
  ref: { id: '1', login: 'channel', displayName: 'Channel', profileImageURL: null },
  followers: null,
  description: null,
  stream:
    startedAt === null ? null : { id: 's', title: '', viewersCount: 7, game: null, startedAt, previewImageURL: null },
  lastBroadcast: null,
});
const morning = '2026-12-24T08:00:00Z';
const noon = '2026-12-24T12:00:00Z';
const evening = '2026-12-24T18:00:00Z';

/** What Twitch answers next when the page asks for the channel; an error is no answer. */
let answers: (ChannelDetails | Error)[];
/** What the page has given the history. */
let history: unknown[];
let page: FakeNode;
let root: Root;

/** The newest session's stream plays, or is over. */
const plays = () => act(async () => engines.at(-1)!.callbacks.onPlaying());
const over = (paused = false) => act(async () => engines.at(-1)!.callbacks.onOver?.(paused));
/** Its first picture stands, as the viewer has paused. */
const stands = () => act(async () => engines.at(-1)!.callbacks.onStill?.());
/** The viewer presses "Erneut versuchen"; React listens where the page is mounted. */
const retry = () =>
  act(async () => {
    const click = new Event('click');
    Object.defineProperty(click, 'target', { value: page.button(text.retry) });
    page.dispatchEvent(click);
  });
/** The spinner in the middle of the stage. */
const isLoading = () => page.names(text.loading);
const props = { cinema: false, fullScreen: false, platform: 'darwin', open: () => undefined } as const;
const show = (target: PlayTarget) =>
  act(async () => root.render(createElement(PlayerPage, { ...props, key: JSON.stringify(target), target })));

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.parse(noon) });
  await i18next.use(initReactI18next).init({ lng: 'de', resources, interpolation: { escapeValue: false } });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval }));
  vi.stubGlobal('document', fakeDocument());
  for (const name of ['HTMLIFrameElement', 'HTMLVideoElement', 'Element']) vi.stubGlobal(name, class {});
  const noChange = () => () => undefined;
  Object.assign(window, {
    HTMLIFrameElement,
    lurk: {
      settings: { get: async () => defaultSettings, onChange: noChange },
      blocker: { state: async () => ({ totals: emptyTotals }), onChange: noChange, record: () => undefined },
      library: {
        record: (entry: unknown) => void history.push(entry),
        addWatchTime: () => undefined,
        resumePosition: async () => 1200,
      },
      twitch: {
        channel: async () => {
          const answer = answers.shift();
          if (!answer || answer instanceof Error) throw answer ?? new Error('not expected');
          return answer;
        },
        video: async () => ({ title: '', thumbnailURL: null, lengthSeconds: 7200, game: null, owner: null }),
      },
      onCommand: noChange,
    },
  });
  engines.length = 0;
  history = [];
  answers = [channel(morning)];
  page = new FakeNode(1, 'div');
  root = createRoot(page as unknown as Element);
  await show({ kind: 'live', login: 'channel' });
  await plays();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a live stream that is over', () => {
  it('ends in the offline panel, and nothing below it speaks of the old broadcast', async () => {
    expect(page.textContent).toContain(viewers);
    answers = [channel(null)];
    await over();
    expect(page.textContent).toContain(offline);
    expect(page.textContent).not.toContain(viewers);
    expect(engines.at(-1)!.started).toBe(false);
    // The minute's question went with the session.
    answers = [channel(noon)];
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(answers).toHaveLength(1);
  });

  it('gives way to the broadcast the channel has begun since', async () => {
    answers = [channel(noon)];
    await over();
    expect(engines.map(({ started, destroyed }) => ({ started, destroyed }))).toEqual([
      { started: true, destroyed: true },
      { started: true, destroyed: false },
    ]);
    await plays();
    expect(page.textContent).toContain(viewers);
    for (const line of [offline, text.failedTitle]) expect(page.textContent).not.toContain(line);
  });

  it('is started anew by itself only once while Twitch still calls the same broadcast live', async () => {
    answers = [channel(morning)];
    await over();
    expect(engines).toHaveLength(2);
    await over();
    expect(engines).toHaveLength(2);
    expect(page.textContent).toContain(text.failedTitle);
    expect(page.textContent).toContain(text.retry);
  });

  it('is started anew once for each broadcast, however many come', async () => {
    for (const next of [noon, evening]) {
      answers = [channel(next)];
      await over();
      await plays();
    }
    expect(engines.map((engine) => engine.started)).toEqual([true, true, true]);
    expect(page.textContent).toContain(viewers);
    expect(page.textContent).not.toContain(text.failedTitle);
  });

  it('says so when Twitch does not answer', async () => {
    answers = [new Error('no answer')];
    await over();
    expect(page.textContent).toContain(resources.de.common.connectionFailed);
    expect(page.textContent).toContain(text.retry);
  });
});

describe('the next player of the same target', () => {
  const startedWith = () => engines.at(-1)!.options;

  it('begins where the viewer was in a video that failed, not where the library left it', async () => {
    await show({ kind: 'vod', id: '7' });
    expect(startedWith()).toEqual({ startPosition: 1200 });
    await act(async () => engines.at(-1)!.callbacks.onFatal('segmentsStalled', 4000));
    await retry();
    expect(startedWith()).toEqual({ startPosition: 4000 });
  });

  it('leaves the filter off that failed, whether the viewer or the end of the stream started it', async () => {
    expect(startedWith()).toMatchObject({ unfiltered: false });
    await act(async () => engines.at(-1)!.callbacks.onFilterFailed?.());
    answers = [channel(noon), channel(noon)];
    await over();
    expect(engines).toHaveLength(2);
    expect(startedWith()).toMatchObject({ unfiltered: true });
    await act(async () => engines.at(-1)!.callbacks.onFatal('segmentsStalled', null));
    await retry();
    expect(engines).toHaveLength(3);
    expect(startedWith()).toMatchObject({ unfiltered: true });
  });
});

describe('a stream the viewer has paused', () => {
  it('is waited for only until its first picture stands, and the history takes it once it plays', async () => {
    answers = [channel(noon)];
    await over(true);
    history = [];
    expect(isLoading()).toBe(true);
    await stands();
    expect(isLoading()).toBe(false);
    expect(page.textContent).toContain(viewers);
    expect(history).toEqual([]);
    await plays();
    expect(history).toHaveLength(1);
  });

  it('shows no loading sign that never ends when it is attached anew', async () => {
    const reattach = () => act(async () => engines.at(-1)!.callbacks.onReattach?.());
    expect(isLoading()).toBe(false);
    await reattach();
    expect(isLoading()).toBe(true);
    await stands();
    expect(isLoading()).toBe(false);
    // One that plays shows it until then.
    await reattach();
    expect(isLoading()).toBe(true);
    await plays();
    expect(isLoading()).toBe(false);
  });

  it('stays paused when the page starts it anew by itself, not when the viewer does', async () => {
    const startedPaused = () => (engines.at(-1)!.options as { paused?: boolean }).paused === true;
    expect(startedPaused()).toBe(false);
    answers = [channel(noon), channel(noon), channel(evening)];
    await over(true);
    expect(startedPaused()).toBe(true);
    await act(async () => engines.at(-1)!.callbacks.onFatal('segmentsStalled', null));
    await retry();
    expect(engines).toHaveLength(3);
    expect(startedPaused()).toBe(false);
    // Nor when the viewer had played it on before its end.
    await over(false);
    expect(engines).toHaveLength(4);
    expect(startedPaused()).toBe(false);
  });
});

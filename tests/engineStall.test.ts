// The engine itself, with the real hls.js in fake time. First the stall watchdog: what hls.js reports, or
// keeps to itself, reaches the rule (StallWatch, tests/playbackFailure.test.ts), and the ladder ends
// in the error screen. Twitch and the browser are stubs: the segments hold sound alone, and unless a
// test says otherwise the picture never has anything left to play – the harshest case for a stream
// that is well. Then a muted stream nobody can see (the rule: tests/unseenStream.test.ts).

import type { FragmentLoaderContext, HlsConfig, LoaderConfiguration } from 'hls.js';
import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineCallbacks, PlayerEngine, QualityLevel } from '../src/renderer/src/player/engine';
import type { PlayTarget } from '../src/shared/models';

// Some play long videos in fake time: 1.5 s on a fast Mac, too near vitest's limit of 5 s for a slow machine.
vi.setConfig({ testTimeout: 30_000 });

/**
 * An HTTP status, or null for a refused request, which fails at once; a segment's request may also stay
 * without a word, get an answer that begins and never ends, or one that holds rubbish.
 */
type Answer = number | null;
type SegmentAnswer = Answer | 'silence' | 'unfinished' | 'rubbish';
/** What a segment asked for at that moment gets, in that session, by its number in the playlist. */
let segment: (seconds: number, session: string, n: number) => SegmentAnswer;
/** What a request for a media playlist gets, in that session. */
let playlistAnswer: (session: string, audio: boolean) => Answer;
let quality: 'auto' | 'audio' | '1080' | '360' | '160';
/** How long a segment that has come takes into the picture's buffer (ms). */
let appendMs: number;
/** The browser hands the media source over; it does not for a window that was never shown. */
let opens: boolean;
/** How many seconds the picture still has to play, whatever is loaded. */
let ahead: (seconds: number) => number;
/** Whether the segment that comes `at` seconds into the stream is an ad, which the filter removes, in that session. */
let ad: (at: number, session: string) => boolean;
/** From when to when Twitch announces an ad break to the sessions that have it, in seconds into the stream, or null. */
let announced: [number, number] | null;
/** When the live stream ends, in that session. */
let endsAt: (session: string) => number;
/** Whether its playlist says so then; without the end tag it only stands still. */
let saysEnd: (session: string) => boolean;
/** How long the answer to a request for a media playlist takes (ms), in that session. */
let playlistTakes: (session: string) => number;
/** Whether Twitch gives the channel a second session. */
let secondSource: boolean;
let blocker: boolean;
let adSwitch: boolean;
let video: FakeVideo;
/** The video when the viewer left the player. */
let left: { paused: boolean; time: number };
let player: PlayerEngine;
/** When the page was told that the first picture stands, as the viewer has paused (s). */
let stills: number[];
/** The end that the banner for a break without a free channel has named, one after the other (s); null once it goes. */
let banner: (number | null)[];
/** How long each hidden break lasted (s), as the page was told at its end; it adds that to what was skipped. */
let skipped: number[];
/** Hears what the page is told, at once. */
let onTold: (cause: string) => void;
let mediaSource: FakeMediaSource;
/** When the viewer chooses another quality (s), by its height; null is "Automatisch". */
let choices: { at: number; height: number | 'audio' | null }[];
/** When the viewer uses the ad blocker's switch (s), with which what is on screen plays anew. */
let shieldAt: number;
/** The browser refuses what is to go into the picture's buffer from then on (s), until the media source is new. */
let refusedFrom: number;
/** So many media sources in a row refuse it. */
let refusals: number;
/** With that the media source has ended: hls.js then takes a new one by itself, else Lurk has it do so. */
let refusalEndsSource: boolean;
/** The last refusal: when (s), and where the picture was. */
let refused: { at: number; place: number };
/** When the video got a media source (s). */
let attached: number[];
/** Told of each. */
let onAttach: () => void;
let startedAt: number;
const now = () => (Date.now() - startedAt) / 1000;

/** The channel and the source whose session an address belongs to. */
const sessionOf = (url: string) => url.split('?')[1]!;

const rubbish = new Uint8Array(400);
/** Two seconds of silence, as AAC frames (ADTS) that hls.js can take apart. */
const sound = new Uint8Array(94 * 16).map((_byte, i) => [0xff, 0xf1, 0x4c, 0x80, 0x02, 0x1f, 0xfc][i % 16] ?? 0);

const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p"
https://video.ttvnw.net/720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"
https://video.ttvnw.net/audio.m3u8`;

const numberIn = (url: string) => parseInt(url.split('/').at(-1)!);

/** 30 s of a live stream that goes on until it ends, or a whole video. */
function playlist(live: boolean, session: string): string {
  const end = endsAt(session);
  const first = live ? 1000 + Math.floor(Math.min(now(), end) / 2) : 0;
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${first}`];
  if (announced && ad(announced[0], session)) {
    const [from, to] = announced;
    const start = new Date(startedAt + from * 1000).toISOString();
    lines.push(`#EXT-X-DATERANGE:ID="stitched-ad-1",START-DATE="${start}",DURATION=${to - from}`);
  }
  for (let n = first; n < first + 15; n++) {
    const at = (n - 1014) * 2;
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(startedAt + at * 1000).toISOString()}`);
    lines.push(`#EXTINF:2.000,${live && ad(at, session) ? 'Amazon|1' : 'live'}`);
    lines.push(`https://video.ttvnw.net/${n}.ts?${session}`);
  }
  return [...lines, ...(live && (now() < end || !saysEnd(session)) ? [] : ['#EXT-X-ENDLIST'])].join('\n');
}

type Buffered = Pick<TimeRanges, 'length' | 'start' | 'end'>;
const nothing: Buffered = { length: 0, start: () => 0, end: () => 0 };

/**
 * What the HTML standard says of a video that is played and paused: play() and pause() take effect at once and are
 * told as tasks of their own; the end pauses it as well, and is told so; a new source, or none, pauses it without a
 * word, and what was still to be told is never told.
 */
class FakeVideo extends EventTarget {
  paused = true;
  muted = false;
  /** From a jump until there is something to play at that place. */
  seeking = false;
  duration = Infinity;
  playbackRate = 1;
  textTracks = Object.assign(new EventTarget(), { length: 0 });
  querySelectorAll = () => [];
  /** hls.js notes the announced ad breaks on a text track, unless the filter has taken them out. */
  ownerDocument = { createElement: () => ({ track: {}, remove: () => undefined }) };
  appendChild = () => undefined;
  getBoundingClientRect = () => ({ width: 1280, height: 720 });
  protected time = 0;
  private source = '';
  private tasks: NodeJS.Timeout[] = [];
  /** The first picture of this source was there. */
  private hasPicture = false;

  async play(): Promise<void> {
    if (!this.paused) return;
    this.paused = false;
    this.tell('play');
    if (this.readyState > 2) this.tell('playing');
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.tell('pause');
  }
  load(): void {
    for (const task of this.tasks.splice(0)) clearTimeout(task);
    this.paused = true;
    this.time = 0;
    this.seeking = false;
    this.hasPicture = false;
  }
  get src(): string {
    return this.source;
  }
  set src(url: string) {
    this.source = url;
    this.load();
  }
  removeAttribute(): void {
    this.source = '';
  }
  /** Something has come into the picture's buffer. */
  came(): void {
    this.look();
  }
  /** Whether there is a first picture now. */
  protected look(): void {
    if (this.readyState < 2) return;
    this.seeking = false;
    if (this.hasPicture) return;
    this.hasPicture = true;
    this.tell('loadeddata');
    if (!this.paused) this.tell('playing');
  }
  protected task(run: () => void): void {
    this.tasks.push(setTimeout(run, 0));
  }
  private tell(event: string): void {
    this.task(() => this.dispatchEvent(new Event(event)));
  }
  get ended(): boolean {
    return false;
  }
  get readyState(): number {
    return ahead(now()) > 0 ? 4 : 1;
  }
  get buffered(): Buffered {
    const left = ahead(now());
    return left > 0 ? { length: 1, start: () => this.time, end: () => this.time + left } : nothing;
  }
  get currentTime() {
    return this.time;
  }
  /** As a browser tells of it: hls.js, which jumps this way itself, then gives up what it is loading. */
  set currentTime(time: number) {
    this.time = time;
    this.seeking = true;
    this.dispatchEvent(new Event('seeking'));
    this.look();
  }
}

class FakeSourceBuffer extends EventTarget {
  constructor(private readonly source: FakeMediaSource) {
    super();
  }
  updating = false;
  buffered = nothing;
  private change(buffered: Buffered, came = () => undefined as void) {
    this.updating = true;
    setTimeout(() => {
      this.buffered = buffered;
      this.updating = false;
      came();
      this.dispatchEvent(new Event('updateend'));
    }, appendMs);
  }
  appendBuffer = () => {
    if (now() >= refusedFrom) {
      if (refusalEndsSource) this.source.readyState = 'ended';
      refused = { at: now(), place: video.currentTime };
      throw new Error('refused');
    }
    this.change({ length: 1, start: () => 0, end: () => 1e6 }, () => video.came());
  };
  /** hls.js empties it for "Automatisch"; what it only cuts off does not show. */
  remove = (from: number, to: number) => this.change(from === 0 && to === Infinity ? nothing : this.buffered);
  abort = () => undefined;
}

const isAttached = (source: FakeMediaSource) => {
  mediaSource = source;
  attached.push(now());
  onAttach();
};

class FakeMediaSource extends EventTarget {
  static isTypeSupported = () => true;
  readyState = 'closed';
  duration = NaN;
  addSourceBuffer = () => new FakeSourceBuffer(this);
  endOfStream = () => undefined;
  constructor() {
    super();
    isAttached(this);
    if (now() >= refusedFrom && --refusals === 0) refusedFrom = Infinity;
    if (!opens) return;
    setTimeout(() => {
      this.readyState = 'open';
      this.dispatchEvent(new Event('sourceopen'));
    }, 1);
  }
}

/** A live stream's segments, which hls.js loads itself. */
class FakeRequest {
  readyState = 0;
  status = 0;
  response: ArrayBuffer | null = null;
  onreadystatechange: (() => void) | null = null;
  private session = '';
  private n = NaN;
  open = (_method: string, url: string) => {
    this.session = sessionOf(url);
    this.n = numberIn(url);
    this.readyState = 1;
  };
  abort = () => void (this.onreadystatechange = null);
  getAllResponseHeaders = () => '';
  send = () => {
    const answer = segment(now(), this.session, this.n);
    if (answer === 'silence') return;
    setTimeout(() => {
      this.status = typeof answer === 'number' ? answer : answer === null ? 0 : 200;
      this.response = answer === 'rubbish' ? rubbish.slice().buffer : answer === 200 ? sound.slice().buffer : null;
      this.readyState = answer === 'unfinished' ? 3 : 4;
      this.onreadystatechange?.();
    }, 50);
  };
}

/** What the main process fetches: playlists, and a video's segments. */
const twitch = (live: boolean) => ({
  playback: async (target: PlayTarget, source = 'primary') => {
    if (source === 'backup' && !secondSource) throw new Error('no answer');
    return `https://usher.ttvnw.net/master.m3u8?${target.kind === 'live' ? target.login : 'video'}-${source}`;
  },
  playlist: async (url: string) => {
    const session = sessionOf(url);
    if (url.includes('usher')) return { status: 200, text: master.replaceAll('.m3u8', `.m3u8?${session}`) };
    const takes = playlistTakes(session);
    if (takes > 0) await new Promise((resolve) => setTimeout(resolve, takes));
    const status = playlistAnswer(session, url.includes('audio'));
    if (status === null) throw new Error('no answer');
    return { status, text: status === 200 ? playlist(live, session) : '' };
  },
  segment: async (url: string) => {
    const answer = segment(now(), sessionOf(url), numberIn(url));
    // The main process gives a request up after 30 s.
    const wait = answer === 'silence' || answer === 'unfinished' ? 30_000 : 500;
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (answer === 'rubbish') return { status: 200, data: rubbish.slice() };
    if (typeof answer !== 'number') throw new Error('no answer');
    return { status: answer, data: answer === 200 ? sound.slice() : null };
  },
  cancelSegment: () => undefined,
});

/**
 * Plays for that many seconds and returns what the page was told: a failure's cause, `filter` for the
 * filter's failure, and what was done about ad breaks. `paused`: the viewer had paused the player before this one.
 */
async function play(
  kind: 'live' | 'vod',
  seconds: number,
  site: object = twitch(kind === 'live'),
  startPosition: number | null = null,
  paused = false,
): Promise<{ at: number; cause: string; place: number | null }[]> {
  vi.stubGlobal('lurk', {
    settings: {
      get: async () => ({ blocker: { enabled: blocker }, player: { adSwitch, quality, lowLatency: true } }),
    },
    subscriptions: { adSwitchCandidates: async () => [{ ref: { id: '2', login: 'other' }, title: '' }] },
    blocker: { state: async () => ({ user: { text: '' } }) },
    twitch: site,
  });
  const { PlayerEngine } = await import('../src/renderer/src/player/engine');
  const told: Awaited<ReturnType<typeof play>> = [];
  const tell = (cause: string) => {
    told.push({ at: now(), cause, place: null });
    onTold(cause);
  };
  let menu: QualityLevel[] = [];
  const callbacks: EngineCallbacks = {
    onPreroll: () => tell('pre-roll'),
    onPrerollDone: () => tell('pre-roll over'),
    onPlaying: () => undefined,
    onLevels: (levels) => (menu = levels),
    onLevel: () => undefined,
    onFatal: (cause, place) => told.push({ at: now(), cause, place }),
    onFilterFailed: () => tell('filter'),
    onAdHide: () => tell('hide'),
    onAdUpdate: () => tell('new end'),
    onAdResume: (seconds) => {
      skipped.push(seconds);
      tell('resume');
    },
    onSourceSwitch: () => tell('second source'),
    onDetour: () => tell('other channel'),
    onDetourEnd: () => tell('back'),
    onOver: (paused) => tell(paused ? 'over, paused' : 'over'),
    onStill: () => stills.push(now()),
    onNoAlternative: (active, until) => banner.push(active && until !== null ? (until - startedAt) / 1000 : null),
  };
  const engine = new PlayerEngine(video as unknown as HTMLVideoElement, callbacks);
  player = engine;
  stills = [];
  banner = [];
  skipped = [];
  const target: PlayTarget = kind === 'live' ? { kind, login: 'channel' } : { kind, id: '1' };
  void engine.start(target, { startPosition, channelId: '1', paused });
  for (const { at, height } of choices) {
    // The menu knows no height for "Nur Audio".
    const wanted = height === 'audio' ? null : height;
    const index = () => (height === null ? -1 : menu.find((level) => level.height === wanted)!.index);
    setTimeout(() => engine.setLevel(index()), at * 1000);
  }
  if (shieldAt < seconds) setTimeout(() => void engine.reload(), shieldAt * 1000);
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  left = { paused: video.paused, time: video.currentTime };
  engine.destroy();
  // The document outlives every player.
  expect(getEventListeners(document as EventTarget, 'visibilitychange')).toEqual([]);
  return told;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  startedAt = Date.now();
  segment = () => 200;
  playlistAnswer = () => 200;
  quality = 'auto';
  appendMs = 1;
  opens = true;
  ahead = () => 0;
  ad = () => false;
  announced = null;
  endsAt = () => Infinity;
  saysEnd = () => true;
  playlistTakes = () => 0;
  secondSource = true;
  blocker = true;
  adSwitch = false;
  video = new FakeVideo();
  choices = [];
  shieldAt = Infinity;
  refusedFrom = Infinity;
  refusals = 1;
  refusalEndsSource = false;
  attached = [];
  onAttach = () => undefined;
  onTold = () => undefined;
  vi.stubGlobal('self', globalThis);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('location', new URL('lurk://app/index.html'));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('MediaSource', FakeMediaSource);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stream');
  vi.stubGlobal('SourceBuffer', FakeSourceBuffer);
  vi.stubGlobal('HTMLVideoElement', FakeVideo);
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

for (const answer of [null, 503]) {
  const what = answer === null ? 'no answer' : `a ${answer}`;

  it(`a live stream whose segments get ${what} plays on unfiltered, then shows the error`, async () => {
    segment = () => answer;
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['filter', 'segmentsStalled']);
    expect(told[0]!.at).toBeGreaterThanOrEqual(45);
    // Unfiltered it has the whole time again.
    expect(told[1]!.at - told[0]!.at).toBeGreaterThanOrEqual(45);
    expect(told[1]!.at).toBeLessThan(100);
  });

  it(`a video whose segments get ${what} shows the error`, async () => {
    segment = () => answer;
    const told = await play('vod', 300);
    expect(told.map((event) => event.cause)).toEqual(['segmentsStalled']);
    expect(told[0]!.at).toBeGreaterThanOrEqual(45);
    expect(told[0]!.at).toBeLessThan(50);
  });

  // hls.js reports this once and then nothing more; the video is still paused, as nothing started it.
  it(`"Nur Audio" whose playlist gets ${what} shows the error`, async () => {
    quality = 'audio';
    playlistAnswer = (_session, audio) => (audio ? answer : 200);
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['filter', 'playlistStalled']);
    expect(told[1]!.at).toBeLessThan(100);
  });
}

// hls.js asks for each of them again for 32 s. Taken for requests without an answer, they would then be started
// again until the 45 s are over.
it('a video whose segments Twitch no longer has shows the error with hls.js’s own cause', async () => {
  segment = () => 404;
  const told = await play('vod', 300);
  expect(told.map((event) => event.cause)).toEqual(['fragLoadError']);
  expect(told[0]!.at).toBeLessThan(45);
});

/** So many segments come, and every later one gets `answer`; returns when the first of those was asked for. */
function faultAfter(count: number, answer: SegmentAnswer): () => number {
  let asked = 0;
  let since = NaN;
  segment = (seconds) => {
    if (++asked <= count) return 200;
    if (asked === count + 1) since = seconds;
    return answer;
  };
  return () => since;
}

for (const [answer, what] of [
  ['silence', 'never get an answer'],
  ['unfinished', 'get an answer that never ends'],
  ['rubbish', 'cannot be read'],
] as const) {
  it(`a live stream whose segments ${what} plays on unfiltered, then shows the error`, async () => {
    const since = faultAfter(5, answer);
    const told = await play('live', 600);
    // Unfiltered it gets rubbish from the start, which hls.js itself gives up on.
    expect(told.map((event) => event.cause)).toEqual([
      'filter',
      answer === 'rubbish' ? 'fragParsingError' : 'segmentsStalled',
    ]);
    expect(told[0]!.at - since()).toBeGreaterThanOrEqual(45);
    expect(told[0]!.at - since()).toBeLessThan(48);
    expect(told[1]!.at - since()).toBeLessThan(96);
  });

  it(`a video whose segments ${what} shows the error`, async () => {
    const since = faultAfter(5, answer);
    const told = await play('vod', 600);
    expect(told.map((event) => event.cause)).toEqual(['segmentsStalled']);
    // A request that may still bring something does not count: the main process has given up the second one.
    const [from, to] = answer === 'rubbish' ? [45, 48] : [60, 64];
    expect(told[0]!.at - since()).toBeGreaterThanOrEqual(from);
    expect(told[0]!.at - since()).toBeLessThan(to);
  });
}

it('an answer that never ends is no failure while the next ones come', async () => {
  let asked = 0;
  segment = () => (++asked === 20 ? 'unfinished' : 200);
  expect(await play('live', 300)).toEqual([]);
  expect(asked).toBeGreaterThan(20);
});

// After a pause the picture runs far behind the live edge. hls.js then breaks such an answer off only
// once the picture stands, and plays on a few seconds later.
it('an answer that never ends is no failure while a long buffer plays, nor right after it', async () => {
  let asked = 0;
  let stuckAt = NaN;
  segment = (seconds) => {
    if (++asked !== 20) return 200;
    stuckAt = seconds;
    return 'unfinished';
  };
  ahead = (seconds) => (asked < 20 ? 70 : Math.max(0, 70 - (seconds - stuckAt)));
  expect(await play('live', 300)).toEqual([]);
  expect(asked).toBeGreaterThan(20);
});

it('a stream whose answers never end again shows the error 20 s after a long buffer has played', async () => {
  const since = faultAfter(20, 'unfinished');
  ahead = (seconds) => (Number.isNaN(since()) ? 70 : Math.max(0, 70 - (seconds - since())));
  const told = await play('live', 300);
  expect(told.map((event) => event.cause)).toEqual(['filter', 'segmentsStalled']);
  // The picture counts as standing with less than 1 s left.
  expect(told[0]!.at - since()).toBeGreaterThanOrEqual(89);
  expect(told[0]!.at - since()).toBeLessThan(93);
});

// In a break the filter removes hls.js has nothing new to ask for, so it gets over the last segment before
// it only some time after the break.
it('the last segment before a break that the filter removes may hang: no failure', async () => {
  // A jump that never comes to its end: the picture stands before the break, and does not reach it.
  Object.defineProperty(video, 'seeking', { get: () => true, set: () => undefined });
  ad = (at) => at >= 42 && at < 76;
  const asked: SegmentAnswer[] = [];
  segment = (seconds) => {
    asked.push(seconds >= 40 && seconds < 76 ? 'unfinished' : 200);
    return asked.at(-1)!;
  };
  expect(await play('live', 200)).toEqual([]);
  expect(asked.filter((answer) => answer === 'unfinished')).toHaveLength(1);
  expect(asked.at(-1)).toBe(200);
});

// The watchdog may look before the network has answered again.
it('a stream that plays on after sleep is no failure', async () => {
  playlistTakes = () => 300;
  setTimeout(() => vi.setSystemTime(Date.now() + 10 * 60_000), 60_000);
  expect(await play('live', 300)).toEqual([]);
});

it('a seek in a video gives its segments the whole time again', async () => {
  segment = () => 503;
  setTimeout(() => video.dispatchEvent(new Event('seeking')), 40_000);
  const told = await play('vod', 300);
  expect(told.map((event) => event.cause)).toEqual(['segmentsStalled']);
  expect(told[0]!.at).toBeGreaterThanOrEqual(85);
});

it('segments that fail for a while and come again are no failure', async () => {
  segment = (seconds) => (seconds > 20 && seconds < 50 ? 503 : 200);
  expect(await play('live', 300)).toEqual([]);
});

// hls.js leaves them out, one after the other. In a video that is a jump, in a live stream it is right: the live
// edge moves on, and the stream with it.
it.each([404, 403])('a live stream stays at its edge while Twitch refuses its segments (%i)', async (status) => {
  let newest = 0;
  segment = (seconds, _session, n) => {
    if (seconds < 45) newest = Math.max(newest, n);
    return seconds > 20 && seconds < 60 ? status : 200;
  };
  ahead = () => 8;
  expect(await play('live', 300)).toEqual([]);
  // By then Twitch lists 1036, and hls.js keeps 18 s behind that.
  expect((1036 - newest) * 2).toBeLessThan(25);
});

it('nothing is asked for in a window that was never shown, and that is no failure', async () => {
  opens = false;
  expect(await play('live', 300)).toEqual([]);
});

it('segments that fail while the stream is paused are no failure', async () => {
  watch();
  segment = (seconds) => (seconds < 20 ? 200 : null);
  // Half a second before the picture has played all that came.
  at(37.5, () => video.pause());
  expect(await play('live', 300)).toEqual([]);
  expect(left).toEqual({ paused: true, time: expect.closeTo(49.5, 0) });
});

// The page still shows its loading sign, which is to end.
it('a stream paused before its first picture shows the error, too, when no segment comes', async () => {
  segment = () => null;
  at(20, () => video.pause());
  expect(causes(await play('live', 300))).toEqual(['filter', 'segmentsStalled']);
  expect(stills).toEqual([]);
});

it('a video whose segments come but never get into the picture’s buffer shows the error', async () => {
  appendMs = 3_600_000;
  const told = await play('vod', 300);
  expect(told.map((event) => event.cause)).toEqual(['segmentsStalled']);
  expect(told[0]!.at).toBeGreaterThanOrEqual(45);
  expect(told[0]!.at).toBeLessThan(50);
});

// Videos over a slow line, in the sizes Twitch's have: a segment holds 10 s, which are 10 MB in 1080p and
// 310 kB in 160p. The picture plays what has come.

const bandwidths = {
  '1080p': 8_000_000,
  '720p': 3_500_000,
  '480p': 1_500_000,
  '360p': 700_000,
  '160p': 250_000,
  audio_only: 160_000,
};
type Quality = keyof typeof bandwidths;
const segmentSeconds = 10;
const segmentCount = 360;

const videoMaster = [
  '#EXTM3U',
  ...Object.entries(bandwidths).flatMap(([name, bandwidth]) => {
    const height = parseInt(name);
    const size = `RESOLUTION=${Math.round((height * 16) / 9)}x${height},FRAME-RATE=${height > 480 ? 60 : 30}`;
    const what = height ? `${size},CODECS="avc1.4D401F,mp4a.40.2"` : 'CODECS="mp4a.40.2"';
    return [`#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},${what},VIDEO="${name}"`, `https://video.ttvnw.net/${name}.m3u8`];
  }),
].join('\n');

/** With an init segment for each quality, as some of Twitch's have; no end while the broadcast still runs. */
const videoPlaylist = (name: string, running: boolean) =>
  [
    `#EXTM3U\n#EXT-X-TARGETDURATION:${segmentSeconds}\n#EXT-X-MAP:URI="https://video.ttvnw.net/${name}/init.mp4"`,
    ...Array.from(
      { length: segmentCount },
      (_, n) => `#EXTINF:${segmentSeconds}.000,\nhttps://video.ttvnw.net/${name}/${n}.ts`,
    ),
    ...(running ? [] : ['#EXT-X-ENDLIST']),
  ].join('\n');

/** A segment's sound, behind a tag (ID3) of private data that makes it as large as one with a picture. */
function sizedSegment(name: Quality): Uint8Array {
  const data = new Uint8Array((bandwidths[name] * segmentSeconds) / 8);
  const frames = Math.round((segmentSeconds * 48_000) / 1024);
  const tag = data.length - frames * 16;
  /** What a tag or a part of it begins with: its name, and the size of the rest with 7 bits to a byte. */
  const head = (at: number, title: string, size: number) =>
    data.set([...Buffer.from(title), ...[21, 14, 7, 0].map((shift) => (size >> shift) & 127)], at);
  head(0, 'ID3\x04\0\0', tag - 10);
  head(10, 'PRIV', tag - 20);
  for (let n = 0; n < frames; n++) data.set(sound.subarray(0, 16), tag + n * 16);
  return data;
}

/** Plays what has come, from where it was put. */
class PlayingVideo extends FakeVideo {
  /** hls.js names the playlist's end, also while the broadcast still runs. */
  override duration = segmentCount * segmentSeconds;
  /** What has come: from where to where, in more than one part when a segment is missing. */
  private parts: [number, number][] = [];
  /** For how many seconds it has had nothing to play since the first picture. */
  stood = 0;
  /** Where it has played last. */
  place = 0;
  /** From where to where it has jumped, in whole seconds. */
  jumps: [number, number][] = [];
  /** No data at all until the first segment has come, as in a browser: hls.js hardly ever gives that one up. */
  override get readyState(): number {
    return this.parts.length > 0 ? super.readyState : 0;
  }
  /** What has played does not count: hls.js would take a segment for appended as soon as it has come. */
  override get buffered(): Buffered {
    const { parts, time } = this;
    return {
      length: parts.length,
      start: (n: number) => Math.max(parts[n]![0], Math.min(time, parts[n]![1])),
      end: (n: number) => parts[n]![1],
    };
  }
  override get ended() {
    return this.time >= this.duration;
  }
  left = () => {
    const part = this.parts.find(([from, to]) => from <= this.time && this.time < to);
    return part ? part[1] - this.time : 0;
  };
  /** The media source is gone, and with it the place. */
  override load(): void {
    super.load();
    this.parts = [];
  }
  /** The segment that is on its way into the buffer; the init segment, which goes first, brings nothing to play. */
  coming = NaN;
  /**
   * Segment `coming` is there; the first may be anywhere. The last is longer than the playlist says, as Twitch's
   * are.
   */
  override came(): void {
    const n = this.coming;
    if (Number.isNaN(n)) return;
    const from = n * segmentSeconds;
    const to = from + segmentSeconds + (n === segmentCount - 1 ? 0.04 : 0);
    this.duration = Math.max(this.duration, to);
    const part = this.parts.find((known) => known[0] < to && from <= known[1]);
    if (part) part[1] = Math.max(part[1], to);
    else this.parts.push([from, to]);
    super.came();
  }
  move = (seconds: number) => {
    // hls.js goes to where the video starts once there is something to play.
    if (this.paused || this.time < (this.parts[0]?.[0] ?? 0) || this.ended) return;
    const played = Math.min(seconds, this.left());
    if (this.time > 0) this.stood += seconds - played;
    if (played === 0) return;
    if (Math.abs(this.time - this.place) > 0.5) this.jumps.push([Math.round(this.place), Math.round(this.time)]);
    this.time += played;
    this.place = this.time;
    this.dispatchEvent(new Event('timeupdate'));
    if (!this.ended) return;
    this.task(() => {
      this.paused = true;
      for (const event of ['pause', 'ended']) this.dispatchEvent(new Event(event));
    });
  };
  /** The viewer goes to a place that is not loaded. */
  seek = (time: number) => {
    this.parts = [[time, time]];
    this.currentTime = time;
  };
}

/**
 * Five minutes of a video over a line of `speed` kB/s. The request number `lost` gets no answer, nor does
 * the first one for the init segment of `noInit`; at 100 s the viewer goes to `seek`. What is asked for from
 * `brokenFrom` until `brokenUntil` (s) cannot be read, and from `downFrom` until `downUntil` (s) every segment
 * gets a 503, or another `downStatus`; those at the places `missing` always get a 404. It starts at `start`, and
 * the broadcast may still be `running`.
 */
async function playOver(
  speed: (seconds: number) => number,
  {
    lost = 0,
    noInit = '',
    seek = NaN,
    brokenFrom = Infinity,
    brokenUntil = Infinity,
    downFrom = 0,
    downUntil = 0,
    downStatus = 503,
    missing = [] as number[],
    start = 0,
    running = false,
  } = {},
) {
  startedAt = Date.now();
  const picture = new PlayingVideo();
  video = picture;
  ahead = picture.left;
  setInterval(() => picture.move(0.1), 100);
  if (!Number.isNaN(seek)) setTimeout(() => picture.seek(seek), 100_000);
  const segments = new Map<Quality, Uint8Array>();
  const asked: Quality[] = [];
  /** The places of the segments asked for: 0 is the first one of the video. */
  const places: number[] = [];
  const names = new Set<string>();
  /** When a playlist was asked for last. */
  let readAt = 0;
  const open = new Set<string>();
  const inits = new Set<string>();
  let atOnce = 0;
  const site = {
    ...twitch(false),
    playlist: async (url: string) => {
      const name = /(\w+)\.m3u8/.exec(url)![1]!;
      readAt = now();
      return { status: 200, text: name === 'master' ? videoMaster : videoPlaylist(name, running) };
    },
    segment: async (url: string, request: string, onProgress: (loaded: number) => void) => {
      const name = url.split('/').at(-2) as Quality;
      if (url.endsWith('init.mp4')) {
        const isLost = name === noInit && !inits.has(name);
        inits.add(name);
        await new Promise((resolve) => setTimeout(resolve, isLost ? 30_000 : 100));
        if (isLost) throw new Error('no answer');
        return { status: 200, data: new Uint8Array(1200) };
      }
      const isLost = asked.push(name) === lost;
      const place = numberIn(url);
      places.push(place);
      if (now() >= downFrom && now() < downUntil) return { status: downStatus, data: null };
      if (missing.includes(place)) return { status: 404, data: null };
      const isBroken = now() >= brokenFrom && now() < brokenUntil;
      names.add(request);
      open.add(request);
      atOnce = Math.max(atOnce, open.size);
      const data = segments.get(name) ?? sizedSegment(name);
      segments.set(name, data);
      let came = 0;
      let cameBefore = 0;
      for (let tenths = 1; came < data.length; tenths++) {
        if (!open.has(request)) return { status: 0, data: null };
        came += isLost ? 0 : speed(now()) * 100;
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (tenths % 10 === 0 && came > 0 && came < data.length) onProgress(came);
        if (tenths % 300 > 0) continue;
        // As the main process gives up what brings next to nothing in 30 s.
        if (came - cameBefore < 300_000) {
          open.delete(request);
          throw new Error('no answer');
        }
        cameBefore = came;
      }
      open.delete(request);
      if (isBroken) return { status: 200, data: rubbish.slice() };
      picture.coming = place;
      return { status: 200, data };
    },
    cancelSegment: (request: string) => open.delete(request),
  };
  const told = await play('vod', 300, site, start);
  const { stood, place: time, jumps } = picture;
  return { told, asked, places, names, atOnce, readAt, stood, time, jumps };
}

it.each([250, 200, 40])('a video over a line of %i kB/s starts and then plays without a stop', async (speed) => {
  const { told, asked, stood } = await playOver(() => speed);
  expect(told).toEqual([]);
  expect(stood).toBeLessThan(1);
  expect(asked).not.toContain('1080p');
});

it.each([250, 180, 110, 40])('a video goes on in a lower quality on a line that drops to %i kB/s', async (speed) => {
  const { told, asked, names, atOnce, stood } = await playOver((seconds) => (seconds < 60 ? 2000 : speed));
  expect(told).toEqual([]);
  expect(stood).toBeLessThan(5);
  expect(asked).toContain('1080p');
  // What hls.js gives up ends, else it would take the line from what comes in its place.
  expect(atOnce).toBe(1);
  expect(names.size).toBe(asked.length);
});

// hls.js measures the line by how long each segment loaded, and half-way through one by what has come.
it.each([1650, 6000])('a video over a line of %i kB/s goes straight to 1080p and stays there', async (speed) => {
  const { told, asked, stood } = await playOver(() => speed);
  expect(told).toEqual([]);
  expect(stood).toBe(0);
  expect(asked[0]).toBe('480p');
  expect(asked.length).toBeGreaterThan(20);
  expect(new Set(asked.slice(1))).toEqual(new Set(['1080p']));
});

it('a video over a slow line goes on after a seek to what is not loaded', async () => {
  const { told, stood } = await playOver((seconds) => (seconds < 60 ? 2000 : 110), { seek: 1800 });
  expect(told).toEqual([]);
  expect(stood).toBeLessThan(10);
});

it('a video over a slow line starts although its first segment gets no answer', async () => {
  const { told, stood } = await playOver(() => 110, { lost: 1 });
  expect(told).toEqual([]);
  expect(stood).toBeLessThan(1);
});

// The viewer's choice: the picture stands again and again, but each segment comes in the end.
it('a video in a chosen quality that is too much for the line still comes, piece by piece', async () => {
  quality = '1080';
  // The watchdog also looks between a segment's last byte and its way into the buffer.
  appendMs = 3000;
  const slow = await playOver(() => 100);
  expect(slow.told).toEqual([]);
  expect(slow.asked).toEqual(['1080p', '1080p', '1080p']);
  const missed = await playOver(() => 400, { lost: 2 });
  expect(missed.told).toEqual([]);
  expect(missed.asked.length).toBeGreaterThan(8);
});

// It has come, and only the buffer is slow: none of the 100 s it took may count then as if it had failed.
it('a segment that took long to come is no failure while the picture’s buffer takes it in', async () => {
  quality = '1080';
  appendMs = 25_000;
  expect((await playOver(() => 100)).told).toEqual([]);
});

// Whoever sees the picture stand chooses a lower quality. The segment on its way had come well until then.
it.each([null, 360])('a choice by hand on a slow line is no failure (%s)', async (height) => {
  quality = '1080';
  choices = [{ at: 90, height }];
  const { told, asked, time } = await playOver((seconds) => (seconds < 10 ? 2000 : 120));
  expect(told).toEqual([]);
  expect(asked.slice(0, 3)).toEqual(['1080p', '1080p', '1080p']);
  expect(asked.slice(4)).not.toContain('1080p');
  expect(time).toBeGreaterThan(200);
});

// Whoever sees that the line is too slow for the higher quality goes back – also before the first segment, as
// after "Nur Audio", when the picture's playlists are attached anew.
it.each([
  [40, 52],
  [3, 8],
])('a higher quality tried on a slow line (%i to %i s) does not hold up the lower one', async (at, back) => {
  quality = '360';
  choices = [
    { at, height: 1080 },
    { at: back, height: 360 },
  ];
  const { told, asked, atOnce, time } = await playOver(() => 100);
  expect(told).toEqual([]);
  expect(asked.filter((name) => name === '1080p')).toHaveLength(1);
  expect(atOnce).toBe(1);
  // One segment in 1080p takes 100 s.
  expect(time).toBeGreaterThan(270);
});

/** The qualities chosen, by the time (s); a number alone is when the ad blocker is turned off. */
function viewerDoes(course: number | Record<number, (typeof choices)[number]['height']>): void {
  if (typeof course === 'number') shieldAt = course;
  else choices = Object.entries(course).map(([at, height]) => ({ at: Number(at), height }));
}

// It is given up only for a lower quality, and only while it loads.
it.each([
  ['in a lower quality', '1080', 60, { 40: 360, 52: 1080 }, [0, 0, 1]],
  ['in the chosen quality', 'auto', 60, { 5: 480 }, [0, 1, 2]],
  ['that has come', '1080', 100, { 101: 360 }, [0, 1, 2]],
] as const)('a segment %s is not given up for a choice by hand', async (_what, from, speed, chosen, expected) => {
  quality = from;
  appendMs = 3000;
  viewerDoes(chosen);
  const { places } = await playOver(() => speed);
  expect(places.slice(0, 3)).toEqual(expected);
});

// hls.js takes the video of a broadcast that still runs for a live stream, whose place is its end. After 32 s
// it gives up and Lurk starts it again.
it.each([
  { running: true, start: 0, downUntil: 1 },
  { running: true, start: 1805, downUntil: 1 },
  { running: false, start: 1805, downUntil: 35 },
])('a video whose first segment fails still starts where it is to start (%o)', async (course) => {
  const { told, places } = await playOver(() => 2000, course);
  expect(told).toEqual([]);
  const place = Math.floor(course.start / segmentSeconds);
  expect([...new Set(places)].slice(0, 3)).toEqual([place, place + 1, place + 2]);
});

/** The segments asked for since the viewer went to `seek`, which was not loaded. */
const askedSince = (places: number[], seek: number) => places.slice(places.indexOf(Math.floor(seek / segmentSeconds)));

// Until the place of a seek back has come, hls.js itself goes on where the picture had played before.
it.each([
  ['a lower quality', 303, { 103: null, 106: 360 }],
  ['"Nur Audio"', 0, { 103: 'audio' }],
  ['the ad blocker', 303, 103],
] as const)('a video goes on where the viewer went, whatever starts it again: %s', async (_what, seek, course) => {
  quality = '1080';
  viewerDoes(course);
  for (const running of [false, true]) {
    const { told, places } = await playOver((s) => (s < 60 ? 2000 : 100), { start: 1200, seek, running });
    expect(told).toEqual([]);
    const since = askedSince(places, seek);
    expect(since.length).toBeGreaterThan(2);
    expect(Math.max(...since)).toBeLessThan(60);
  }
});

it.each([
  // The watchdog has looked two seconds ago.
  ['the ad blocker', 41.9],
  // The picture stands, and "Automatisch" has thrown away what had played.
  ['a lower quality', { 90: 360, 92: null, 94: 1080, 96: 360 }],
] as const)('a video that plays goes on exactly there when it is started again: %s', async (_what, course) => {
  quality = '1080';
  viewerDoes(course);
  const { places, jumps } = await playOver((s) => (s < 30 ? 2000 : 100), { start: 1200 });
  expect(jumps).toEqual([[0, 1200]]);
  expect(places.lastIndexOf(120)).toBe(0);
  expect(places.length).toBeGreaterThan(9);
});

// The viewer turns the ad blocker off before the first segment after that has come.
it('a video goes on exactly there when the browser had to take a new media source', async () => {
  quality = '1080';
  refusedFrom = 20;
  shieldAt = 38.3;
  let renewed = false;
  setTimeout(() => (renewed = refusedFrom === Infinity), 38_000);
  const { told, jumps } = await playOver(() => 2000, { start: 1200 });
  expect(renewed).toBe(true);
  expect(told).toEqual([]);
  expect(jumps).toEqual([[0, 1200]]);
});

// Told to start at the very end, hls.js begins at 0.
it.each([
  ['the ad blocker', 80],
  ['"Nur Audio"', { 80: 'audio' }],
] as const)('a video that has ended stays at its end when it is started again: %s', async (_what, course) => {
  viewerDoes(course);
  const { told, jumps, time } = await playOver(() => 2000, { start: 3535 });
  expect(told).toEqual([]);
  expect(jumps).toEqual([
    [0, 3535],
    [3600, 3599],
  ]);
  expect(time).toBeCloseTo(3600.04);
});

// Whoever drags the slider to its right end is at the playlist's end. Once the last segment has come, that is some ms
// before the video's, and the video has not ended.
it.each([
  ['the ad blocker', 120],
  ['"Nur Audio"', { 120: 'audio' }],
] as const)('a video paused at its end stays there when it is started again: %s', async (_what, course) => {
  viewerDoes(course);
  for (const running of [false, true]) {
    at(99, () => video.pause());
    const before = stateAt(119);
    const after = stateAt(200);
    at(201, () => void video.play());
    const { told, jumps, time } = await playOver(() => 2000, { start: 1200, seek: 3600, running });
    expect(told).toEqual([]);
    expect(await before).toEqual({ paused: true, time: 3600 });
    expect(await after).toEqual({ paused: true, time: expect.closeTo(3599, 1) });
    // Played on, it plays its last second.
    expect(jumps.slice(1).map(([, to]) => to)).toEqual([3599]);
    expect(time).toBeCloseTo(3600.04);
  }
});

// hls.js takes it for a live stream, and by its segments' own times the first one begins some ms after 0.
it('the video of a broadcast that still runs plays from its beginning when the viewer goes there', async () => {
  const { places, time, jumps } = await playOver(() => 2000, { start: 1200, seek: 0, running: true });
  expect(askedSince(places, 0).slice(0, 3)).toEqual([0, 1, 2]);
  expect(jumps.at(-1)![1]).toBe(0);
  expect(time).toBeGreaterThan(190);
  expect(time).toBeLessThan(201);
});

// Of a live stream's segments hls.js leaves out those that failed, one after the other, up to its end.
it.each([
  ['', NaN, 1805],
  [' after a seek back', 303, 303],
])('a fault at Twitch moves nobody in the video of a broadcast that still runs%s', async (_when, seek, from) => {
  const course = { start: 1805, seek, running: true, downFrom: 95 };
  const { told, places, time, readAt } = await playOver(() => 2000, { ...course, downUntil: 133 });
  expect(told).toEqual([]);
  // A minute is loaded ahead.
  expect(Math.max(...askedSince(places, from)) * segmentSeconds).toBeLessThan(time + 80);
  expect(time).toBeGreaterThan(from + 150);
  // The broadcast goes on, and with it the playlist.
  expect(readAt).toBeGreaterThan(280);
  const lasting = await playOver(() => 2000, { ...course, downUntil: Infinity });
  expect(lasting.told.map((event) => event.cause)).toEqual(['segmentsStalled']);
  expect(lasting.places.length).toBeLessThan(60);
});

// Nothing would bring it.
it('one segment that Twitch no longer has costs its ten seconds in the video of a running broadcast', async () => {
  const course = { start: 1805, running: true };
  const { told, jumps, stood } = await playOver(() => 2000, { ...course, missing: [189] });
  expect(told).toEqual([]);
  expect(jumps.slice(1)).toEqual([[1890, 1900]]);
  expect(stood).toBeLessThan(1);
  // Back before it the viewer does not wait for it once more.
  const again = await playOver(() => 2000, { ...course, missing: [189], seek: 1885 });
  expect(again.told).toEqual([]);
  expect(again.jumps.at(-1)).toEqual([1890, 1900]);
  expect(again.stood).toBeLessThan(10);
  // So does the next lone one, also right after a segment that came.
  const apart = await playOver(() => 2000, { ...course, missing: [189, 191] });
  expect(apart.told).toEqual([]);
  expect(apart.jumps.slice(1)).toEqual([
    [1890, 1900],
    [1910, 1920],
  ]);
  // Two in a row are no lone segment: left out one by one they would take the viewer to the end.
  const two = await playOver(() => 2000, { ...course, missing: [189, 190] });
  expect(two.told.map((event) => event.cause)).toEqual(['fragLoadError']);
  expect(two.jumps).toHaveLength(1);
  expect(two.time).toBeGreaterThan(1885);
});

it.each([
  ['', NaN, 1970],
  [' after a seek back', 303, 310],
])('40 s of 404 cost ten seconds in the video of a broadcast that still runs%s', async (_when, seek, to) => {
  const course = { start: 1805, seek, running: true, downFrom: 95, downStatus: 404 };
  const { told, jumps } = await playOver(() => 2000, { ...course, downUntil: 133 });
  expect(told).toEqual([]);
  expect(jumps.at(-1)![1]).toBe(to);
  const lasting = await playOver(() => 2000, { ...course, downUntil: Infinity });
  expect(lasting.told.map((event) => event.cause)).toEqual(['fragLoadError']);
  expect(lasting.told[0]!.at).toBeGreaterThan(135);
  expect(lasting.told[0]!.at).toBeLessThan(150);
  expect(lasting.jumps).toHaveLength(1);
  expect(lasting.told[0]!.place).toBeCloseTo(seek || lasting.time, 0);
});

// "Erneut versuchen" starts there. What has played ends before a place that never came.
it.each([
  ['where it plays', { start: 1805, downFrom: 95 }, 1960],
  ['where the viewer went', { start: 1805, downFrom: 95, seek: 303 }, 303],
  ['where it was to start', { start: 1805 }, 1805],
])('a video that fails says where the viewer is: %s', async (_where, course, place) => {
  for (const running of [false, true]) {
    const { told } = await playOver(() => 2000, { ...course, running, downUntil: Infinity });
    expect(told).toHaveLength(1);
    expect(told[0]!.place).toBeCloseTo(place, 0);
  }
});

// These it may leave out: asked for again, they would be no better.
it('segments that cannot be read for a while are no failure in the video of a broadcast that still runs', async () => {
  const course = { start: 1805, running: true, brokenFrom: 20 };
  const { told, stood } = await playOver(() => 2000, { ...course, brokenUntil: 40 });
  expect(told).toEqual([]);
  expect(stood).toBeLessThan(10);
  // Only the missing error counts here: hls.js's times for the stub's sound no longer fit the picture's after so many.
  expect((await playOver(() => 2000, { ...course, brokenUntil: 60 })).told).toEqual([]);
});

// With minutes loaded in a low quality hls.js asks for the higher one only when they have nearly played.
it('a higher quality by hand on a slow line is no failure, however much was loaded', async () => {
  quality = '160';
  choices = [{ at: 5, height: 1080 }];
  const { told, asked, time } = await playOver((seconds) => (seconds < 3 ? 2000 : 88));
  expect(told).toEqual([]);
  expect(asked.at(-1)).toBe('1080p');
  expect(time).toBeGreaterThan(150);
});

it('a choice by hand gives a video its whole time, although a segment had failed before', async () => {
  quality = '1080';
  choices = [{ at: 110, height: 360 }];
  const { told, asked } = await playOver(lineWithGap(120));
  expect(told).toEqual([]);
  // The second segment failed at 62 s, and the choice ended the next request for it.
  expect(asked.slice(0, 4)).toEqual(['1080p', '1080p', '1080p', '360p']);
});

// hls.js then breaks off what is loading now, the new quality's segment, and has to be told so to go on.
it('a video plays on when the init segment of a quality fails that the viewer has left', async () => {
  quality = '160';
  choices = [
    { at: 9, height: 480 },
    { at: 28, height: 160 },
  ];
  const { told, asked, stood, time } = await playOver(() => 180, { noInit: '480p' });
  expect(told).toEqual([]);
  expect(asked.filter((name) => name === '480p')).toHaveLength(1);
  expect(stood).toBeLessThan(5);
  expect(time).toBeGreaterThan(280);
});

// Before the first segment has come hls.js does not go on even so. What it broke off is not loading any more.
it('a video shows the error when hls.js breaks off its first segment and asks for no other', async () => {
  choices = [
    { at: 5, height: 160 },
    { at: 10, height: null },
  ];
  const { told, asked } = await playOver(() => 20, { noInit: '160p' });
  expect(asked).toEqual(['480p', '160p', '480p']);
  expect(told.map((event) => event.cause)).toEqual(['segmentsStalled']);
  // 45 s from the last choice on.
  expect(told[0]!.at).toBeGreaterThanOrEqual(55);
  expect(told[0]!.at).toBeLessThan(58);
});

it('a choice by hand does not save a video whose segments cannot be read', async () => {
  quality = '1080';
  choices = [{ at: 90, height: 720 }];
  const { told } = await playOver((seconds) => (seconds < 10 ? 2000 : 150), { brokenFrom: 10 });
  expect(told).toHaveLength(1);
});

it('a choice by hand gives a live stream its whole time as well', async () => {
  let since = NaN;
  segment = (seconds) => {
    if (seconds > 20 && Number.isNaN(since)) since = seconds;
    return seconds > 20 && seconds < 64 ? 'unfinished' : 200;
  };
  choices = [{ at: 64, height: 360 }];
  const slow = {
    ...twitch(true),
    playlist: async (url: string) => {
      if (url.includes('usher')) return { status: 200, text: videoMaster };
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return { status: 200, text: playlist(true, 'channel-primary') };
    },
  };
  expect(await play('live', 200, slow)).toEqual([]);
  expect(since).toBeLessThan(24);
});

/** A slow line on which nothing comes for half a minute. */
const lineWithGap = (after: number) => (seconds: number) => {
  if (seconds < 2) return 5000;
  return seconds > 31 && seconds < 64 ? 0 : after;
};

it('a gap in a slow line is no failure: the segment is asked for again, and comes', async () => {
  quality = '1080';
  const { told, asked, time } = await playOver(lineWithGap(200));
  expect(told).toEqual([]);
  // The second one twice; it had loaded for 60 s when the main process gave it up.
  expect(asked).toHaveLength(7);
  expect(time).toBeGreaterThan(30);
});

it('a segment that hls.js gave up says only that, and one that is over is not given up', async () => {
  type Request = { name: string; onProgress: (loaded: number) => void; answer: (a: object) => void; fail: () => void };
  const requests: Request[] = [];
  const cancelled: string[] = [];
  vi.stubGlobal('lurk', {
    twitch: {
      segment: (_url: string, name: string, onProgress: Request['onProgress']) =>
        new Promise((answer, fail) => requests.push({ name, onProgress, answer, fail })),
      cancelSegment: (name: string) => cancelled.push(name),
    },
  });
  const { segmentLoader } = await import('../src/renderer/src/player/engine');
  const load = (sn: number | 'initSegment' = 1) => {
    const loader = new (segmentLoader())({} as HlsConfig);
    const callbacks = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn(), onAbort: vi.fn() };
    const context = { url: 'https://video.ttvnw.net/1.ts', frag: { sn } } as FragmentLoaderContext;
    loader.load(context, {} as LoaderConfiguration, callbacks);
    return { loader, callbacks, request: requests.at(-1)! };
  };
  const answer = { status: 200, data: new Uint8Array(9) };
  const settled = () => vi.advanceTimersByTimeAsync(1);

  for (const end of [(late: Request) => late.answer(answer), (late: Request) => late.fail()]) {
    const { loader, callbacks, request } = load();
    loader.abort();
    request.onProgress(5);
    end(request);
    await settled();
    expect(cancelled.splice(0)).toEqual([request.name]);
    expect(loader.stats).toMatchObject({ aborted: true, loaded: 0 });
    expect(callbacks.onSuccess).not.toHaveBeenCalled();
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onAbort).toHaveBeenCalledOnce();
  }

  // hls.js would break off the next init segment and its segment for it, again and again.
  const init = load('initSegment');
  init.loader.abort();
  expect(cancelled.splice(0)).toEqual([init.request.name]);
  expect(init.callbacks.onAbort).not.toHaveBeenCalled();

  const [came, failed] = [load(), load()];
  came.request.answer(answer);
  failed.request.fail();
  await settled();
  expect(came.callbacks.onSuccess).toHaveBeenCalledOnce();
  expect(failed.callbacks.onError).toHaveBeenCalledOnce();
  for (const { loader, callbacks } of [came, failed]) {
    loader.destroy();
    loader.abort();
    expect(callbacks.onAbort).not.toHaveBeenCalled();
  }
  expect(cancelled).toEqual([]);
});

/** A video whose picture moves through what has come, in a window as Chromium treats it (measured on macOS). */
class SeenVideo extends FakeVideo {
  override muted = true;
  private pausedByWindow = false;
  /** How far the picture's buffer reaches (s). */
  private reach = 0;

  override get readyState() {
    return this.time < this.reach ? 4 : 1;
  }
  override get buffered() {
    const { reach } = this;
    return reach === 0 ? nothing : { length: 1, start: () => 0, end: () => reach };
  }
  /** Each segment adds its 2 s; the first is the one at 12 s, 18 s before the live edge. */
  override came(): void {
    this.reach = Math.max(this.reach, this.time, 12) + 2;
    super.came();
  }
  override load(): void {
    super.load();
    this.reach = 0;
    this.pausedByWindow = false;
  }
  /** By itself, not by a jump. */
  move(seconds: number): void {
    if (this.paused || this.time >= this.reach) return;
    this.time = Math.min(this.time + seconds, this.reach);
    this.dispatchEvent(new Event('timeupdate'));
  }

  override async play() {
    await super.play();
    if (document.hidden) this.unseen();
  }
  override pause() {
    this.pausedByWindow = false;
    super.pause();
  }

  unseen(): void {
    if (!this.muted || document.pictureInPictureElement === (this as unknown) || this.paused) return;
    this.pause();
    this.pausedByWindow = true;
  }
  seen(): void {
    if (!this.pausedByWindow) return;
    this.pausedByWindow = false;
    void this.play();
  }
}

let seenVideo: SeenVideo;
let hiddenSince: number;

/** The stream plays in a SeenVideo from now on. */
function watch(): void {
  seenVideo = new SeenVideo();
  video = seenVideo;
  hiddenSince = Infinity;
  const everySoOften = setInterval;
  everySoOften(() => seenVideo.move(0.1), 100);
  // After a minute without sound the page's intervals come once a minute.
  vi.stubGlobal('setInterval', (run: () => void, ms: number) => {
    let last = 0;
    return everySoOften(() => {
      if (seenVideo.muted && now() - hiddenSince > 60 && now() - last < 60) return;
      last = now();
      run();
    }, ms);
  });
}

const at = (seconds: number, run: () => void) => void setTimeout(run, seconds * 1000);
const setHidden = (hidden: boolean) => {
  Object.assign(document, { hidden });
  hiddenSince = hidden ? now() : Infinity;
  document.dispatchEvent(new Event('visibilitychange'));
  if (hidden) seenVideo.unseen();
  else seenVideo.seen();
};
const hide = () => setHidden(true);
const show = () => setHidden(false);
/** How far the picture is behind the clock: always the same while a live stream plays. */
const behind = () => now() - seenVideo.currentTime;
/** `behind` at that moment. */
const behindAt = (seconds: number) => new Promise<number>((resolve) => at(seconds, () => resolve(behind())));
/** `behind` when the viewer left the player. */
const behindLast = () => now() - left.time;
/** To within a segment of the stream. */
const near = (value: number, expected: number) => expect(Math.abs(value - expected)).toBeLessThan(2);
const causes = (told: { cause: string }[]) => told.map((event) => event.cause);
/** The browser closes the media source: hls.js takes a new one, whatever is loaded. */
const loseSource = () => {
  mediaSource.readyState = 'closed';
  mediaSource.dispatchEvent(new Event('sourceclose'));
};
/** The video at that moment. */
const stateAt = (seconds: number) =>
  new Promise<typeof left>((resolve) => at(seconds, () => resolve({ paused: video.paused, time: video.currentTime })));

describe('a stream that ends in an ad break', () => {
  beforeEach(() => {
    ad = (seconds) => seconds >= 100;
    endsAt = () => 130;
    // The picture reaches the break some seconds after the live edge, so the second source was read in its own.
    watch();
  });

  it('is over', async () => {
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['hide', 'over']);
    expect(told[1]!.at).toBeGreaterThanOrEqual(130);
    expect(told[1]!.at).toBeLessThan(140);
  });

  it('is over only once the break was to end', async () => {
    announced = [100, 160];
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['hide', 'over']);
    expect(told[1]!.at).toBeCloseTo(160, 0);
  });

  it('is over, too, when hls.js has stopped after a failure in the break', async () => {
    playlistAnswer = (session) => (session === 'channel-primary' && now() > 110 && now() < 115 ? 404 : 200);
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['hide', 'over']);
    expect(told[1]!.at).toBeLessThan(140);
  });

  it('goes on from the second source when that one goes on, after the break there', async () => {
    ad = (seconds, session) => seconds >= 100 && (session === 'channel-primary' || seconds < 200);
    endsAt = (session) => (session === 'channel-primary' ? 130 : Infinity);
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['hide', 'resume', 'second source']);
  });

  it('is over when the second source can no longer be read', async () => {
    endsAt = (session) => (session === 'channel-primary' ? 130 : Infinity);
    playlistAnswer = (session) => (session === 'channel-backup' && now() > 150 ? 404 : 200);
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['hide', 'over']);
    expect(told[1]!.at).toBeGreaterThan(160);
    expect(told[1]!.at).toBeLessThan(170);
  });

  it('is over when the second source stands still', async () => {
    saysEnd = (session) => session === 'channel-primary';
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['hide', 'over']);
    expect(told[1]!.at).toBeGreaterThan(160);
    expect(told[1]!.at).toBeLessThan(170);
  });

  it('waits for what a second source that is only just read says, as after the shield', async () => {
    ad = (seconds, session) => seconds >= 100 && (session === 'channel-primary' || seconds < 200);
    endsAt = (session) => (session === 'channel-primary' ? 130 : Infinity);
    playlistTakes = (session) => (session === 'channel-backup' ? 2000 : 0);
    shieldAt = 150.2;
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['hide', 'hide', 'resume', 'second source']);
  });
});

describe('an ad break that Twitch marks only after its segments were read', () => {
  // The filter cuts them, whether the picture has loaded them or stands before them.
  for (const [back, way] of [
    [20, 'second source'],
    [20, 'hide'],
    [12, 'hide'],
    [6, 'hide'],
  ] as const) {
    it(`does not leave the picture standing without a word: ${back} s of it, ${way}`, async () => {
      secondSource = way !== 'hide';
      ad = (seconds, session) =>
        (way === 'hide' || session === 'channel-primary') && now() >= 100 && seconds >= 100 - back && seconds < 160;
      const told = await play('live', 200);
      expect(causes(told)).toEqual(way === 'hide' ? ['hide', 'resume'] : [way]);
      // The picture is about 26 s behind this clock.
      near(told[0]!.at, 126 - back);
    });
  }
});

describe('a hidden break whose stream is lost', () => {
  beforeEach(() => {
    ad = (seconds) => seconds >= 100 && seconds < 160;
    secondSource = false;
    // Each fails so late that the fatal errors come too far apart to use up the restarts, as with Twitch's variants.
    playlistTakes = () => (now() > 135 ? 8000 : 0);
    watch();
  });

  it('ends in the error screen, although hls.js would ask for ever', async () => {
    playlistAnswer = () => (now() > 135 ? null : 200);
    const told = await play('live', 400);
    expect(causes(told)).toEqual(['hide', 'playlistUnreadable']);
    expect(told[1]!.at).toBeGreaterThan(165);
    expect(told[1]!.at).toBeLessThan(190);
  });

  it('goes on once the stream is back in time', async () => {
    playlistAnswer = () => (now() > 135 && now() < 160 ? null : 200);
    expect(causes(await play('live', 400))).toEqual(['hide', 'resume']);
  });

  it('starts anew when the stream comes back after hls.js was given up', async () => {
    playlistAnswer = () => (now() > 135 && now() < 172 ? null : 200);
    expect(causes(await play('live', 400))).toEqual(['hide', 'resume']);
  });

  it('is waited for however long it lasts while its playlist goes on', async () => {
    ad = (seconds) => seconds >= 100 && seconds < 280;
    expect(causes(await play('live', 400))).toEqual(['hide', 'resume']);
  });

  it('is not lost because the last segment before it never came', async () => {
    ad = (seconds) => seconds >= 100 && seconds < 280;
    playlistTakes = () => 0;
    segment = (seconds) => (seconds > 90 && seconds < 280 ? 'silence' : 200);
    expect(causes(await play('live', 400))).toEqual(['hide', 'resume']);
  });
});

describe('a stream nobody can see', () => {
  beforeEach(watch);

  it('goes on at the live edge once the window is back', async () => {
    const before = behindAt(29);
    at(30, hide);
    const unseen = behindAt(629);
    at(630, show);
    const after = behindAt(632);
    expect(await play('live', 900)).toEqual([]);
    expect((await unseen) - (await before)).toBeGreaterThan(595);
    near((await after) - (await before), 0);
    near(behindLast() - (await before), 0);
  });

  it('does so when it began unseen, as after a raid', async () => {
    hide();
    at(300, show);
    const after = behindAt(302);
    expect(await play('live', 303)).toEqual([]);
    // The 30 s before it began are there at the start, and the picture begins 18 s behind the edge.
    near(await after, -12);
  });

  it('does so again after a return for a moment only', async () => {
    const before = behindAt(29);
    at(30, hide);
    at(200, () => {
      show();
      hide();
    });
    at(400, show);
    at(400.3, hide);
    at(600, show);
    await play('live', 602);
    near(behindLast() - (await before), 0);
  });

  it('keeps the place where the viewer paused it, before or while nobody could see it', async () => {
    const before = behindAt(19);
    at(20, () => seenVideo.pause());
    at(30, hide);
    at(330, show);
    at(340, () => void seenVideo.play());
    const between = behindAt(341);
    // With sound Chromium pauses nothing, and a media key does.
    at(350, () => (seenVideo.muted = false));
    at(360, hide);
    at(380, () => seenVideo.pause());
    at(480, show);
    at(490, () => void seenVideo.play());
    await play('live', 500);
    near((await between) - (await before), 320);
    near(behindLast() - (await between), 110);
  });

  it('does so when the viewer paused it by closing picture-in-picture', async () => {
    Object.assign(document, { pictureInPictureElement: seenVideo });
    const before = behindAt(19);
    at(20, hide);
    at(40, () => {
      // Gone before Lurk hears of the pause, which could then be Chromium's; but that does not play on.
      Object.assign(document, { pictureInPictureElement: null });
      seenVideo.pause();
    });
    at(140, show);
    at(150, () => void seenVideo.play());
    await play('live', 160);
    near(behindLast() - (await before), 110);
  });

  it('leaves it so when the stream is started again later, too', async () => {
    Object.assign(document, { pictureInPictureElement: seenVideo });
    at(20, hide);
    at(40, () => {
      Object.assign(document, { pictureInPictureElement: null });
      seenVideo.pause();
    });
    at(140, show);
    shieldAt = 150;
    expect(await play('live', 200)).toEqual([]);
    expect(left.paused).toBe(true);
  });

  it('plays on with sound, without a jump', async () => {
    seenVideo.muted = false;
    const before = behindAt(29);
    at(30, hide);
    const unseen = behindAt(299);
    at(300, show);
    await play('live', 302);
    near(await unseen, await before);
    near(behindLast(), await before);
  });

  it('keeps the place in a video', async () => {
    at(10, hide);
    at(300, show);
    await play('vod', 302);
    expect(left.time).toBeGreaterThan(10);
    expect(left.time).toBeLessThan(13);
  });

  it('tells nothing of an ad break that came and went meanwhile', async () => {
    ad = (seconds) => seconds >= 100 && seconds < 160;
    const before = behindAt(29);
    at(30, hide);
    at(400, show);
    expect(await play('live', 402)).toEqual([]);
    // The filter took the 60 s of ads out of the stream.
    near(behindLast() - (await before), 60);
  });

  it('hides a running ad break at the return, also when its beginning has left the playlist', async () => {
    ad = (seconds) => seconds >= 200 && seconds < 280;
    // Still in the first segment, the only one this video loads, so that hls.js knows the picture's time.
    at(1, hide);
    const before = behindAt(259);
    at(260, show);
    const after = behindAt(262);
    const paused = new Promise((resolve) => at(262, () => resolve(seenVideo.paused)));
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['hide', 'resume']);
    expect(told[0]!.at).toBeCloseTo(260, 1);
    expect(await paused).toBe(true);
    // No jump into the break: the picture stands where it stood.
    expect((await after) - (await before)).toBeCloseTo(3, 0);
    expect(told[1]!.at).toBeGreaterThan(280);
    expect(left.paused).toBe(false);
  });

  it('goes on from the second source in time in a muted picture-in-picture, though its timers do not', async () => {
    ad = (seconds, session) => session === 'channel-primary' && seconds >= 140 && seconds < 250;
    Object.assign(document, { pictureInPictureElement: seenVideo });
    at(20, hide);
    const told = await play('live', 200);
    expect(causes(told)).toEqual(['second source']);
    near(told[0]!.at, 158);
  });

  it('goes on from the second source at the return, not before', async () => {
    ad = (seconds, session) => session === 'channel-primary' && seconds >= 200 && seconds < 280;
    at(30, hide);
    at(260, show);
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['second source']);
    expect(told[0]!.at).toBeCloseTo(260, 1);
  });

  for (const [way, choose] of [
    ['with sound', () => (seenVideo.muted = false)],
    ['in picture-in-picture', () => Object.assign(document, { pictureInPictureElement: seenVideo })],
  ] as const) {
    it(`goes on from the second source in a break when the viewer, who had paused it ${way}, plays it`, async () => {
      ad = (seconds, session) => session === 'channel-primary' && seconds >= 70 && seconds < 250;
      choose();
      at(20, hide);
      at(50, () => seenVideo.pause());
      at(110, () => void seenVideo.play());
      const told = await play('live', 160);
      expect(causes(told)).toEqual(['second source']);
      // The picture is 76 s behind then.
      near(told[0]!.at, 146);
      expect(left.paused).toBe(false);
    });

    it(`stays paused after a failure when the viewer has paused it unseen ${way}`, async () => {
      secondSource = false;
      choose();
      let times = 3;
      playlistAnswer = () => (now() >= 100 && times-- > 0 ? 404 : 200);
      at(20, hide);
      at(50, () => seenVideo.pause());
      expect(causes(await play('live', 200))).toEqual(['filter']);
      expect(attached).toHaveLength(2);
      expect(left.paused).toBe(true);
    });
  }

  it('keeps a hidden ad break paused, and catches up when that ended unseen', async () => {
    ad = (seconds) => (seconds >= 40 && seconds < 80) || (seconds >= 200 && seconds < 240);
    const before = behindAt(29);
    at(60, hide);
    at(70, show);
    const paused = new Promise((resolve) => at(75, () => resolve(seenVideo.paused)));
    at(210, hide);
    at(600, show);
    const told = await play('live', 602);
    expect(causes(told)).toEqual(['hide', 'resume', 'hide', 'resume']);
    expect(await paused).toBe(true);
    expect(told[3]!.at).toBeLessThan(600);
    near(behindLast() - (await before), 80);
  });

  /**
   * A break from 60 s on is hidden by then: the picture is 16 s behind the live edge. The timers come once a minute
   * only from a minute later on, 138 s: what is not to wait for them has to happen after that.
   */
  const hiddenBy = 78;

  it('ends a hidden ad break in time, though the timers come once a minute', async () => {
    secondSource = false;
    ad = (seconds) => seconds >= 60 && seconds < 160;
    at(hiddenBy, hide);
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['hide', 'resume']);
    expect(told[1]!.at).toBeGreaterThan(160);
    expect(told[1]!.at).toBeLessThan(170);
  });

  it('does so, too, when hls.js has stopped after a failure in the break', async () => {
    secondSource = false;
    ad = (seconds) => seconds >= 60 && seconds < 160;
    playlistAnswer = (session) => (session === 'channel-primary' && now() > 80 && now() < 86 ? 404 : 200);
    at(hiddenBy, hide);
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['hide', 'resume']);
    expect(told[1]!.at).toBeGreaterThan(160);
    expect(told[1]!.at).toBeLessThan(170);
  });

  it('says in time that the stream is over when it ends in a hidden ad break', async () => {
    ad = (seconds) => seconds >= 60;
    // The second source ends last, and only its own playlist says so.
    endsAt = (session) => (session === 'channel-primary' ? 160 : 166);
    at(hiddenBy, hide);
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['hide', 'over']);
    expect(told[1]!.at).toBeGreaterThan(166);
    expect(told[1]!.at).toBeLessThan(176);
  });

  for (const [way, clear] of [
    ['second source', 'channel-backup'],
    ['other channel', 'other-primary'],
  ]) {
    it(`leaves a hidden ad break for the ${way} in time, too, which then waits for the return`, async () => {
      adSwitch = true;
      ad = (seconds, session) => seconds >= 60 && (session !== clear || seconds < 200);
      at(hiddenBy, hide);
      const told = await play('live', 300);
      expect(causes(told)).toEqual(['hide', 'resume', way]);
      expect(told[2]!.at).toBeGreaterThan(200);
      expect(told[2]!.at).toBeLessThan(230);
      expect(left.paused).toBe(true);
    });
  }

  it('comes back from the other channel of the ad-break switch at the return', async () => {
    adSwitch = true;
    ad = (seconds, session) => session.startsWith('channel') && seconds >= 60 && seconds < 120;
    at(80, hide);
    at(400, show);
    const told = await play('live', 402);
    expect(causes(told)).toEqual(['other channel', 'back']);
    expect(told[1]!.at).toBeCloseTo(400, 1);
  });

  it('ends no stream whose segments fail meanwhile and come again soon after the return', async () => {
    segment = (seconds) => (seconds > 30 && seconds < 650 ? 503 : 200);
    // The picture has played all that came and has stood for some seconds, so the watchdog is waiting already.
    at(56, hide);
    at(630, show);
    expect(await play('live', 800)).toEqual([]);
  });

  it('plays the last seconds of a stream that ended meanwhile, as in a window that can be seen', async () => {
    endsAt = () => 300;
    at(30, hide);
    at(900, show);
    expect(await play('live', 902)).toEqual([]);
    // Its last segment ends at 330 on the picture's clock, which began with 30 s of stream.
    expect(left.time).toBeGreaterThan(320);
    expect(left.time).toBeLessThan(332);
  });

  it('says that the stream is over when it ended meanwhile in an ad break, without hiding that', async () => {
    ad = (seconds) => seconds >= 280;
    endsAt = () => 300;
    at(30, hide);
    at(900, show);
    const told = await play('live', 1100);
    expect(causes(told)).toEqual(['over']);
    expect(told[0]!.at).toBeCloseTo(900, 1);
  });

  for (const [answer, what] of [
    [404, 'get a 404'],
    [503, 'get a 503'],
    [null, 'are refused'],
    ['silence', 'get no answer'],
    ['unfinished', 'get an answer that never ends'],
  ] as const) {
    it(`says that the stream is over when it ended meanwhile and its segments ${what}`, async () => {
      endsAt = () => 300;
      segment = (seconds) => (seconds > 300 ? answer : 200);
      at(30, hide);
      at(900, show);
      const told = await play('live', 1100);
      expect(causes(told)).toEqual(['over']);
      expect(told[0]!.at).toBeLessThan(960);
    });
  }

  describe('and whose second source, which played, ended meanwhile', () => {
    /** Whose segment was asked for last. */
    let loads: string;

    beforeEach(() => {
      ad = (seconds, session) => session === 'channel-primary' && seconds >= 40 && seconds < 80;
      endsAt = (session) => (session === 'channel-backup' ? 400 : Infinity);
      segment = (seconds, session) => {
        loads = session;
        return seconds > endsAt(session) ? 404 : 200;
      };
      at(100, hide);
      at(600, show);
    });

    it('goes back to the first source, which goes on', async () => {
      expect(causes(await play('live', 800))).toEqual(['second source']);
      expect(left.paused).toBe(false);
      expect(loads).toBe('channel-primary');
    });

    it('says that the stream is over when the first source ended too', async () => {
      endsAt = () => 400;
      expect(causes(await play('live', 800))).toEqual(['second source', 'over']);
      expect(left.paused).toBe(true);
    });

    it('says so too when the first source can no longer be read', async () => {
      playlistAnswer = (session) => (session === 'channel-primary' && now() > 400 ? 404 : 200);
      expect(causes(await play('live', 800))).toEqual(['second source', 'over']);
    });
  });
});

it('sees first what comes before a break of the second source that begins just as that one takes over', async () => {
  watch();
  ad = (seconds, session) =>
    session === 'channel-primary' ? seconds >= 100 && seconds < 260 : seconds >= 116 && seconds < 160;
  const told = await play('live', 200);
  expect(causes(told)).toEqual(['second source', 'hide', 'resume']);
  near(told[0]!.at, 116);
  // As far behind the live edge as every new attach.
  near(told[1]!.at, 134);
});

describe('a viewer who has paused', () => {
  const pause = () => video.pause();
  const playOn = () => void video.play();
  /** The three ways past an ad break, and what the page hears of the one that is taken. */
  const ways = [
    ['the second source', 'channel-backup', ['second source']],
    ['another channel', 'other-primary', ['other channel', 'back']],
    ['a hidden break', '', ['hide', 'resume']],
  ] as const;
  /** From when to when every session but that one has an ad break (s). */
  const breakIn = (from: number, to: number, clear: string) => {
    adSwitch = true;
    ad = (seconds, session) => session !== clear && seconds >= from && seconds < to;
  };

  beforeEach(watch);

  for (const [way, clear, told] of ways) {
    describe(`with ${way} at hand`, () => {
      it('keeps the picture through a break, and hears nothing of one that is over', async () => {
        breakIn(70, 130, clear);
        at(60, pause);
        const before = stateAt(61);
        const after = stateAt(199);
        at(200, playOn);
        expect(await play('live', 220)).toEqual([]);
        expect(await after).toEqual(await before);
        expect(left).toEqual({ paused: false, time: expect.closeTo((await before).time + 20, 0) });
      });

      it('hears nothing either of one that is over once the picture is there', async () => {
        breakIn(70, 130, clear);
        at(60, pause);
        const before = stateAt(61);
        at(110, playOn);
        expect(await play('live', 220)).toEqual([]);
        expect(left).toEqual({ paused: false, time: expect.closeTo((await before).time + 110, 0) });
      });

      // hls.js reads a playlist only every 6 s for a picture this far behind, and it reaches back 30 s.
      for (const [when, pauseAt, playAt, from] of [
        ['after a short pause', 66, 76, 70],
        ['after a longer one than a playlist holds', 60, 95, 75],
        ['that is 6 s old', 60, 95, 89],
        ['that is 4 s old', 60, 95, 91],
        ['that is 2 s old', 60, 95, 93],
        ['that has just begun', 60, 95, 95],
        ['that comes soon after', 60, 95, 105],
      ] as const) {
        it(`sees first what comes before a break that runs, ${when}`, async () => {
          breakIn(from, from + 90, clear);
          at(pauseAt, pause);
          at(playAt, playOn);
          const events = await play('live', 300);
          expect(causes(events)).toEqual(told);
          // The picture is 16 s behind the edge, and the pause comes on top.
          near(events[0]!.at, from + 16 + playAt - pauseAt);
          expect(left.paused).toBe(false);
        });
      }

      // The event comes after the pause, and Lurk looks every half a second from the start on.
      it('stays where the viewer paused it just as Lurk looks', async () => {
        breakIn(70, 130, clear);
        at(75, pause);
        expect(await play('live', 180)).toEqual([]);
        expect(left.paused).toBe(true);
      });
    });
  }

  describe('whose ad blocker is off', () => {
    beforeEach(() => {
      blocker = false;
    });

    /** Paused from 60 to 95 s, with an ad break since `from` everywhere but on the other channel. */
    const playedInBreak = (from: number, to: number) => {
      breakIn(from, to, 'other-primary');
      at(60, pause);
      at(95, playOn);
      return play('live', 300);
    };

    it.each([
      ['its end is not known', null],
      ['it ends before the picture is there', [80, 110]],
    ] as const)('is taken past a break that runs at once, or its ads would play: %s', async (_why, says) => {
      announced = says && [...says];
      const told = await playedInBreak(80, 110);
      expect(causes(told)).toEqual(['other channel', 'back']);
      expect(told[0]!.at).toBeCloseTo(95, 1);
    });

    it('is so, too, when Lurk hears of the break only then', async () => {
      const told = await playedInBreak(94, 124);
      expect(causes(told)).toEqual(['other channel', 'back']);
      expect(told[0]!.at).toBeGreaterThan(95);
      expect(told[0]!.at).toBeLessThan(102);
    });

    it('sees first what comes before a break that begins after the viewer plays on, as in any other', async () => {
      const told = await playedInBreak(105, 195);
      expect(causes(told)).toEqual(['other channel', 'back']);
      near(told[0]!.at, 156);
    });

    it('sees first what comes before a break that Twitch says lasts until the picture is there', async () => {
      announced = [80, 170];
      const told = await playedInBreak(80, 170);
      expect(causes(told)).toEqual(['other channel', 'back']);
      near(told[0]!.at, 131);
    });

    it.each([
      ['while no other channel is free', 160],
      ['also when one is free again', 75],
    ])('sees the end that the banner names kept up to date, %s', async (_when, otherUntil) => {
      adSwitch = true;
      ad = (seconds, session) => seconds >= 60 && seconds < (session === 'other-primary' ? otherUntil : 160);
      announced = [60, 120];
      at(80, pause);
      at(100, () => (announced = [60, 160]));
      expect(await play('live', 200)).toEqual([]);
      expect(banner).toEqual([120, 160, null]);
      expect(left.paused).toBe(true);
    });
  });

  it('stays with the other channel when the break is over, and is taken back when it is played', async () => {
    breakIn(70, 130, 'other-primary');
    at(100, pause);
    const before = stateAt(101);
    const after = stateAt(199);
    at(200, playOn);
    const told = await play('live', 220);
    expect(causes(told)).toEqual(['other channel', 'back']);
    expect(told[1]!.at).toBeCloseTo(200, 1);
    expect(await after).toEqual(await before);
    expect(left.paused).toBe(false);
  });

  it('stays with the second source whatever comes, and goes on from there', async () => {
    adSwitch = true;
    // The second source's own break comes and goes, and so does the first source's next one.
    ad = (seconds, session) =>
      session === 'channel-primary' ? seconds >= 40 && seconds < 200 : seconds >= 100 && seconds < 180;
    at(90, pause);
    const before = stateAt(91);
    const after = stateAt(249);
    at(250, playOn);
    expect(causes(await play('live', 270))).toEqual(['second source']);
    expect(await after).toEqual(await before);
    expect(left.paused).toBe(false);
  });

  it('is taken back to the first source for "Nur Audio" only when the picture is played', async () => {
    ad = (seconds, session) => session === 'channel-primary' && seconds >= 40 && seconds < 150;
    let sound = NaN;
    playlistAnswer = (_session, audio) => {
      if (audio && Number.isNaN(sound)) sound = now();
      return 200;
    };
    choices = [{ at: 90, height: 'audio' }];
    at(100, pause);
    at(200, playOn);
    expect(causes(await play('live', 220))).toEqual(['second source']);
    expect(sound).toBeCloseTo(200, 1);
    expect(left.paused).toBe(false);
  });

  it('is taken back to the stream, but does not play it, when the ad-break switch is turned off', async () => {
    breakIn(70, 130, 'other-primary');
    at(100, pause);
    at(200, () => player.setAdSwitch(false));
    expect(causes(await play('live', 220))).toEqual(['other channel', 'back']);
    expect(left.paused).toBe(true);
    expect(stills.at(-1)).toBeGreaterThan(200);
  });

  for (const [what, course] of [
    ['the ad blocker', 100],
    ['"Nur Audio"', { 100: 'audio' }],
  ] as const) {
    it(`sees the first picture stand when the stream is started again: ${what}`, async () => {
      viewerDoes(course);
      at(60, pause);
      const after = stateAt(199);
      at(200, playOn);
      expect(await play('live', 220)).toEqual([]);
      expect((await after).paused).toBe(true);
      expect(stills.map((when) => Math.round(when))).toEqual([60, 100]);
      expect(left.paused).toBe(false);
    });
  }

  // The filter leaves nothing of the playlist, so no picture comes before the break is over.
  it.each([
    ['the ad blocker', () => (shieldAt = 150)],
    ['"Nur Audio"', () => (choices = [{ at: 150, height: 'audio' }])],
    [
      'the other channel has ended',
      () => {
        breakIn(60, 280, 'other-primary');
        endsAt = (session) => (session === 'other-primary' ? 125 : Infinity);
        segment = (seconds, session) => (session === 'other-primary' && seconds > 122 ? 404 : 200);
      },
    ],
  ])('waits for no picture when the stream is started again in a break: %s', async (_what, does) => {
    breakIn(100, 280, '');
    does();
    at(110, pause);
    at(200, playOn);
    const told = (await play('live', 300)).filter((event) => event.at > 175);
    expect(causes(told)).toEqual(['hide', 'resume']);
    expect(told[0]!.at).toBeCloseTo(200, 1);
    // Some 15 s after the new start: Lurk asks for a playlist without a segment again for 12 s.
    expect(stills.at(-1)).toBeGreaterThan(145);
    expect(stills.at(-1)).toBeLessThan(175);
    expect(left.paused).toBe(false);
  });

  it('sees the first picture of the next broadcast stand, and hears nothing of its pre-roll', async () => {
    ad = (seconds) => seconds < 30;
    expect(causes(await play('live', 60))).toEqual(expect.arrayContaining(['pre-roll', 'pre-roll over']));
    expect(left.paused).toBe(false);
    startedAt = Date.now();
    watch();
    at(50, playOn);
    const standing = stateAt(49);
    expect(await play('live', 60, undefined, null, true)).toEqual([]);
    expect((await standing).paused).toBe(true);
    expect(stills).toHaveLength(1);
    expect(left.paused).toBe(false);
  });

  it('is taken back to the stream, and that plays, with "Zurück"', async () => {
    breakIn(70, 130, 'other-primary');
    at(100, pause);
    at(200, () => player.goBack());
    expect(causes(await play('live', 220))).toEqual(['other channel', 'back']);
    expect(left.paused).toBe(false);
  });

  it('is offered the other channel again in the next break after "Zurück" in one', async () => {
    blocker = false;
    adSwitch = true;
    ad = (seconds, session) => session !== 'other-primary' && seconds >= 70 && (seconds < 130 || seconds >= 200);
    at(100, () => player.goBack());
    at(110, pause);
    at(250, playOn);
    const told = await play('live', 260);
    expect(causes(told)).toEqual(['other channel', 'back', 'other channel']);
    expect(told[2]!.at).toBeCloseTo(250, 1);
  });

  it('did not pause a hidden break, which plays on after it', async () => {
    breakIn(70, 130, '');
    at(100, playOn);
    at(100.5, pause);
    const during = stateAt(101);
    expect(causes(await play('live', 160))).toEqual(['hide', 'resume']);
    expect((await during).paused).toBe(true);
    expect(left.paused).toBe(false);
  });

  describe('whose stream fails', () => {
    /** Twitch answers for that session's playlist with a 404 from then on (s); hls.js gives up after three. */
    const gone = (from: number, session: string, times = Infinity) => {
      playlistAnswer = (asked) => (asked === session && now() >= from && times-- > 0 ? 404 : 200);
    };
    /** Whose segment was asked for last, and when. */
    let loads: { session: string; at: number };

    beforeEach(() => {
      segment = (seconds, session) => {
        loads = { session, at: seconds };
        return 200;
      };
    });

    /** What the page hears by the ladder's rung, and which session plays then. */
    const rungs: [string, () => void, string[], string][] = [
      [
        'back at the first source',
        () => {
          ad = (seconds, session) => session === 'channel-primary' && seconds >= 40 && seconds < 70;
          gone(100, 'channel-backup');
        },
        ['second source'],
        'channel-primary',
      ],
      ['unfiltered', () => gone(100, 'channel-primary', 3), ['filter'], 'channel-primary'],
      [
        'back from the other channel',
        () => {
          blocker = false;
          breakIn(40, 150, 'other-primary');
          gone(100, 'other-primary');
        },
        ['other channel', 'back'],
        'channel-primary',
      ],
    ];

    for (const paused of [true, false]) {
      for (const [rung, fail, told, plays] of rungs) {
        it(`${paused ? 'sees its next picture stand' : 'and played on again sees it play'}: ${rung}`, async () => {
          fail();
          at(90, pause);
          if (!paused) at(95, playOn);
          const standing = stateAt(119);
          at(120, playOn);
          expect(causes(await play('live', 130))).toEqual(told);
          expect(loads.session).toBe(plays);
          expect(loads.at).toBeGreaterThan(100);
          expect((await standing).paused).toBe(paused);
          expect(stills.filter((when) => when > 100)).toHaveLength(paused ? 1 : 0);
          expect(left.paused).toBe(false);
        });
      }
    }

    it('shows the error when nothing helps', async () => {
      gone(100, 'channel-primary');
      at(90, pause);
      const told = await play('live', 300);
      expect(causes(told)).toEqual(['filter', 'levelLoadError']);
      expect(stills.filter((when) => when > 100)).toEqual([]);
    });

    it('shows the error when no picture comes any more, too', async () => {
      gone(100, 'channel-primary', 3);
      segment = (seconds) => (seconds < 100 ? 200 : 503);
      at(90, pause);
      expect(causes(await play('live', 300))).toEqual(['filter', 'segmentsStalled']);
    });

    it('hears nothing of the break it failed in, and is back once that is over', async () => {
      secondSource = false;
      ad = (seconds) => seconds >= 100 && seconds < 160;
      announced = [100, 140];
      at(120, () => (announced = [100, 160]));
      gone(110, 'channel-primary', 3);
      at(90, pause);
      const during = stateAt(150);
      const after = stateAt(199);
      at(200, playOn);
      expect(await play('live', 210)).toEqual([]);
      expect(await during).toEqual({ paused: true, time: expect.closeTo(102, 0) });
      expect((await after).paused).toBe(true);
      expect(loads.at).toBeGreaterThan(160);
      expect(stills.at(-1)).toBeGreaterThan(160);
      expect(left.paused).toBe(false);
    });

    for (const [way, clear, told] of ways) {
      it(`is taken past the break it failed in when it is played: ${way}`, async () => {
        breakIn(100, 160, clear);
        gone(110, 'channel-primary', 3);
        at(90, pause);
        at(140, playOn);
        const events = await play('live', 210);
        expect(causes(events)).toEqual(told);
        expect(events[0]!.at).toBeCloseTo(140, 1);
        // Nothing was skipped while the viewer had paused.
        expect(skipped).toEqual(way === 'a hidden break' ? [expect.closeTo(events[1]!.at - 140, 1)] : []);
        expect(left.paused).toBe(false);
      });
    }

    // Without sound Chromium pauses it again at once, but the viewer has not paused it any more.
    it('hears of that break at the first start in sight when it was played unseen before', async () => {
      secondSource = false;
      ad = (seconds) => seconds >= 100 && seconds < 260;
      gone(110, 'channel-primary', 3);
      at(90, pause);
      at(150, hide);
      at(160, playOn);
      at(170, show);
      at(180, playOn);
      const told = await play('live', 280);
      expect(causes(told)).toEqual(['hide', 'resume']);
      expect(told[0]!.at).toBeGreaterThanOrEqual(170);
      expect(told[0]!.at).toBeLessThan(181);
      expect(left.paused).toBe(false);
    });

    it('says that the stream is over, and that the viewer had paused it', async () => {
      endsAt = () => 100;
      segment = (seconds) => (seconds < 100 ? 200 : 404);
      at(50, pause);
      const told = await play('live', 300);
      expect(causes(told)).toEqual(['over, paused']);
    });

    it('says so, too, when it ended in the break it failed in', async () => {
      secondSource = false;
      ad = (seconds) => seconds >= 100;
      endsAt = () => 150;
      gone(110, 'channel-primary', 3);
      at(90, pause);
      expect(causes(await play('live', 300))).toEqual(['over, paused']);
    });
  });
});

describe('a failure of the picture’s buffer', () => {
  /** How often in a row, and whether hls.js takes a new media source by itself. */
  const failures = [
    ['that Lurk has recovered', 1, false],
    ['that Lurk has recovered twice in a row', 2, false],
    ['that hls.js recovers from', 1, true],
    ['that hls.js recovers from twice in a row', 2, true],
    // The third time it counts as fatal: hls.js stops loading, and leaves it to Lurk.
    ['that hls.js recovers from three times in a row', 3, true],
  ] as const;
  const viewers = ['who plays', 'who has paused', 'who pauses meanwhile'] as const;

  /** The failure after which the first new media source came. */
  let failed: typeof refused;
  /** The buffer fails in the minute after 60 s; the viewer who has paused does so at `pausesAt`. */
  const failFrom60 = (times: number, byItself: boolean, viewer: (typeof viewers)[number], pausesAt: number) => {
    refusedFrom = 60;
    refusals = times;
    refusalEndsSource = byItself;
    if (viewer === 'who has paused') at(pausesAt, () => video.pause());
    onAttach = () => {
      if (attached.length !== 2) return;
      failed = refused;
      if (viewer === 'who pauses meanwhile') setTimeout(() => video.pause(), 5);
    };
  };
  /** Each failure has brought a new media source, before the viewer who had paused plays on. */
  const recovered = (times: number) => {
    expect(refusedFrom).toBe(Infinity);
    expect(attached).toHaveLength(1 + times);
    expect(attached.at(-1)).toBeLessThan(110);
  };

  it('in a hidden break leaves it silent, and the stream plays after it', async () => {
    watch();
    secondSource = false;
    ad = (seconds) => seconds >= 100 && seconds < 160;
    let starts = 0;
    video.addEventListener('play', () => starts++);
    at(130, () => {
      starts = 0;
      loseSource();
    });
    at(150, () => expect(starts).toBe(0));
    expect(causes(await play('live', 200))).toEqual(['hide', 'resume']);
    expect(attached).toHaveLength(2);
    expect(starts).toBe(1);
    expect(left.paused).toBe(false);
  });

  for (const [what, times, byItself] of failures) {
    for (const viewer of viewers) {
      const plays = viewer === 'who plays';

      it(`${what} changes nothing for a viewer ${viewer}: a live stream`, async () => {
        watch();
        failFrom60(times, byItself, viewer, 58);
        let asked = 0;
        segment = (seconds) => {
          asked = seconds;
          return 200;
        };
        const after = stateAt(119);
        at(120, () => void video.play());
        expect(await play('live', 200)).toEqual([]);
        recovered(times);
        const { at: failedAt, place } = failed;
        const { paused, time } = await after;
        expect(paused).toBe(!plays);
        near(time - place, plays ? 119 - failedAt : 0);
        expect(stills.some((when) => when > failedAt)).toBe(!plays);
        // The playlist is read on as well.
        expect(left.paused).toBe(false);
        expect(asked).toBeGreaterThan(190);
      });

      it(`${what} changes nothing for a viewer ${viewer}: a video`, async () => {
        // A segment is on its way then; while the video is paused, no other would be asked for.
        failFrom60(times, byItself, viewer, 60.75);
        // hls.js has no other quality to try.
        quality = 'audio';
        const after = stateAt(119);
        at(120, () => void video.play());
        const { told, stood, time: end } = await playOver(() => 20_000, { start: 1200 });
        expect(told).toEqual([]);
        recovered(times);
        const { at: failedAt, place } = failed;
        const { paused, time } = await after;
        expect(paused).toBe(!plays);
        // By hls.js itself: back to where the watchdog had noted the place, two seconds before at most. Each time the
        // picture has to load anew.
        const lost = place + (plays ? 119 - failedAt : 0) - time;
        expect(lost).toBeGreaterThan(-0.2);
        expect(lost).toBeLessThan((byItself ? 2 : 0) + (plays ? times : 0.1));
        expect(stood).toBeLessThan(2);
        near(end - time, 180);
      });
    }
  }
});

describe('a stream that fails while nobody can see it', () => {
  /** The picture's buffer fails at 60 s, or Twitch no longer has the playlist at 100 s. */
  const failures = [
    [
      'buffer',
      () => {
        refusedFrom = 60;
      },
      [],
    ],
    [
      'playlist',
      () => {
        let times = 3;
        playlistAnswer = () => (now() >= 100 && times-- > 0 ? 404 : 200);
      },
      ['filter'],
    ],
  ] as const;

  /** The stream was attached again while the window was away. */
  const wasUnseen = () => {
    expect(attached).toHaveLength(2);
    expect(attached[1]).toBeLessThan(300);
  };

  beforeEach(watch);

  for (const [what, fail, told] of failures) {
    it(`goes on at the live edge at the return: ${what}`, async () => {
      secondSource = false;
      fail();
      at(30, hide);
      at(300, show);
      const last = stateAt(302);
      expect(causes(await play('live', 320))).toEqual(told);
      expect((await last).paused).toBe(false);
      near(left.time - (await last).time, 18);
      expect(stills).toEqual([]);
      wasUnseen();
    });

    it(`stays paused at the return when the viewer had paused it: ${what}`, async () => {
      secondSource = false;
      fail();
      at(25, () => video.pause());
      at(30, hide);
      at(300, show);
      const standing = stateAt(319);
      at(320, () => void video.play());
      expect(causes(await play('live', 330))).toEqual(told);
      expect((await standing).paused).toBe(true);
      expect(left.paused).toBe(false);
      wasUnseen();
    });
  }

  // Chromium plays on only what it has paused itself, and that was the stream before the failure.
  it('plays when the window comes back before the stream is attached again', async () => {
    quality = 'audio';
    playlistTakes = () => 2000;
    let times = 3;
    playlistAnswer = (_session, audio) => (audio && now() >= 100 && times-- > 0 ? 404 : 200);
    onTold = () => setTimeout(show, 200);
    at(30, hide);
    expect(causes(await play('live', 200))).toEqual(['filter']);
    expect(document.hidden).toBe(false);
    expect(left.paused).toBe(false);
  });

  it('hides the break it failed in, and plays after it, as the viewer had not paused it', async () => {
    secondSource = false;
    ad = (seconds) => seconds >= 60 && seconds < 160;
    let times = 3;
    playlistAnswer = () => (now() >= 100 && times-- > 0 ? 404 : 200);
    at(30, hide);
    onTold = (cause) => {
      if (cause === 'hide') setTimeout(show, 5000);
    };
    expect(causes(await play('live', 200))).toEqual(['hide', 'resume']);
    expect(left.paused).toBe(false);
  });

  // Chromium pauses it as well; Lurk leaves it where it is.
  it('goes on in a muted video at the return, too', async () => {
    refusedFrom = 0;
    at(0.2, hide);
    const unseen = stateAt(9);
    at(10, show);
    expect(await play('vod', 15)).toEqual([]);
    expect((await unseen).paused).toBe(true);
    expect(left).toEqual({ paused: false, time: expect.closeTo(5, 0) });
  });
});

it.each([
  ['over', NaN, 3600.04, false],
  ['paused at its end', 3600, 3599, true],
])('a video that is %s stays at its end when its buffer fails', async (_what, seek, place, paused) => {
  if (paused) at(99, () => video.pause());
  at(150, loseSource);
  const { told, jumps } = await playOver(() => 2000, { start: paused ? 1200 : 3535, seek });
  expect(told).toEqual([]);
  expect(jumps.slice(1)).toEqual(paused ? [] : [[3600, 3599]]);
  expect(left).toEqual({ paused: true, time: expect.closeTo(place, 1) });
});

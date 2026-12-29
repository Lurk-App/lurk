// The engine itself, with the real hls.js in fake time. First the stall watchdog: what hls.js reports, or
// keeps to itself, reaches the rule (StallWatch, tests/playbackFailure.test.ts), and the ladder ends
// in the error screen. Twitch and the browser are stubs: the segments hold sound alone, and unless a
// test says otherwise the picture never has anything left to play – the harshest case for a stream
// that is well. Then a muted stream nobody can see (the rule: tests/unseenStream.test.ts).

import type { FragmentLoaderContext, HlsConfig, LoaderConfiguration } from 'hls.js';
import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineCallbacks, QualityLevel } from '../src/renderer/src/player/engine';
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
/** From when to when Twitch announces an ad break, in seconds into the stream; null when it does not. */
let announced: [number, number] | null;
/** When the live stream ends, in that session. */
let endsAt: (session: string) => number;
/** Whether its playlist says so then; without the end tag it only stands still. */
let saysEnd: (session: string) => boolean;
/** How long the answer to a request for a media playlist takes (ms), in that session. */
let playlistTakes: (session: string) => number;
/** Whether Twitch gives the channel a second session. */
let secondSource: boolean;
let adSwitch: boolean;
let video: FakeVideo;
/** When the viewer chooses another quality (s), by its height; null is "Automatisch". */
let choices: { at: number; height: number | 'audio' | null }[];
/** When the viewer uses the ad blocker's switch (s), with which what is on screen plays anew. */
let shieldAt: number;
/** The browser refuses what is to go into the picture's buffer from then on (s), until the media source is new. */
let refusedFrom: number;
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
  if (announced) {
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

class FakeVideo extends EventTarget {
  paused = true;
  duration = Infinity;
  playbackRate = 1;
  textTracks = Object.assign(new EventTarget(), { length: 0 });
  play = async (): Promise<void> => void (this.paused = false);
  pause = (): void => void (this.paused = true);
  load = () => undefined;
  removeAttribute = () => undefined;
  querySelectorAll = () => [];
  getBoundingClientRect = () => ({ width: 1280, height: 720 });
  protected time = 0;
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
    this.dispatchEvent(new Event('seeking'));
  }
}

class FakeSourceBuffer extends EventTarget {
  updating = false;
  buffered = nothing;
  private change(buffered: Buffered) {
    this.updating = true;
    setTimeout(() => {
      this.buffered = buffered;
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    }, appendMs);
  }
  appendBuffer = () => {
    if (now() >= refusedFrom) throw new Error('refused');
    this.change({ length: 1, start: () => 0, end: () => 1e6 });
  };
  /** hls.js empties it for "Automatisch"; what it only cuts off does not show. */
  remove = (from: number, to: number) => this.change(from === 0 && to === Infinity ? nothing : this.buffered);
  abort = () => undefined;
}

class FakeMediaSource extends EventTarget {
  static isTypeSupported = () => true;
  readyState = 'closed';
  duration = NaN;
  addSourceBuffer = () => new FakeSourceBuffer();
  endOfStream = () => undefined;
  constructor() {
    super();
    if (now() >= refusedFrom) refusedFrom = Infinity;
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
 * filter's failure, and what was done about ad breaks.
 */
async function play(
  kind: 'live' | 'vod',
  seconds: number,
  site: object = twitch(kind === 'live'),
  startPosition: number | null = null,
): Promise<{ at: number; cause: string; place: number | null }[]> {
  vi.stubGlobal('lurk', {
    settings: {
      get: async () => ({ blocker: { enabled: true }, player: { adSwitch, quality, lowLatency: true } }),
    },
    subscriptions: { adSwitchCandidates: async () => [{ ref: { id: '2', login: 'other' }, title: '' }] },
    blocker: { state: async () => ({ user: { text: '' } }) },
    twitch: site,
  });
  const { PlayerEngine } = await import('../src/renderer/src/player/engine');
  const told: Awaited<ReturnType<typeof play>> = [];
  const tell = (cause: string) => told.push({ at: now(), cause, place: null });
  let menu: QualityLevel[] = [];
  const callbacks: EngineCallbacks = {
    onPreroll: () => undefined,
    onPlaying: () => undefined,
    onLevels: (levels) => (menu = levels),
    onLevel: () => undefined,
    onFatal: (cause, place) => told.push({ at: now(), cause, place }),
    onFilterFailed: () => tell('filter'),
    onAdHide: () => tell('hide'),
    onAdResume: () => tell('resume'),
    onSourceSwitch: () => tell('second source'),
    onDetour: () => tell('other channel'),
    onDetourEnd: () => tell('back'),
    onOver: () => tell('over'),
  };
  const engine = new PlayerEngine(video as unknown as HTMLVideoElement, callbacks);
  const target: PlayTarget = kind === 'live' ? { kind, login: 'channel' } : { kind, id: '1' };
  void engine.start(target, { startPosition, channelId: '1' });
  for (const { at, height } of choices) {
    // The menu knows no height for "Nur Audio".
    const wanted = height === 'audio' ? null : height;
    const index = () => (height === null ? -1 : menu.find((level) => level.height === wanted)!.index);
    setTimeout(() => engine.setLevel(index()), at * 1000);
  }
  if (shieldAt < seconds) setTimeout(() => void engine.reload(), shieldAt * 1000);
  await vi.advanceTimersByTimeAsync(seconds * 1000);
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
  adSwitch = false;
  video = new FakeVideo();
  choices = [];
  shieldAt = Infinity;
  refusedFrom = Infinity;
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
  segment = () => null;
  setTimeout(() => video.pause(), 20_000);
  expect(await play('live', 300)).toEqual([]);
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
  /** From the viewer's jump until there is something to play again, as in a browser. */
  seeking = false;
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
  get ended() {
    return this.time >= this.duration;
  }
  left = () => {
    const part = this.parts.find(([from, to]) => from <= this.time && this.time < to);
    return part ? part[1] - this.time : 0;
  };
  /** The media source is gone, and with it the place. */
  override load = () => {
    this.time = 0;
    this.parts = [];
    this.seeking = false;
    return undefined;
  };
  /** Segment `n` has come; the first may be anywhere. The last is longer than the playlist says, as Twitch's are. */
  loaded = (n: number) => {
    const from = n * segmentSeconds;
    const to = from + segmentSeconds + (n === segmentCount - 1 ? 0.04 : 0);
    this.duration = Math.max(this.duration, to);
    const part = this.parts.find((known) => known[0] < to && from <= known[1]);
    if (part) part[1] = Math.max(part[1], to);
    else this.parts.push([from, to]);
    if (this.left() > 0) this.seeking = false;
  };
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
    if (this.ended) this.dispatchEvent(new Event('ended'));
  };
  /** The viewer goes to a place that is not loaded. */
  seek = (time: number) => {
    this.parts = [[time, time]];
    this.seeking = true;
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
      picture.loaded(place);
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
it('a video keeps its place when the browser had to take a new media source', async () => {
  quality = '1080';
  refusedFrom = 20;
  shieldAt = 38.3;
  let renewed = false;
  setTimeout(() => (renewed = refusedFrom === Infinity), 38_000);
  const { told, jumps } = await playOver(() => 2000, { start: 1200 });
  expect(renewed).toBe(true);
  expect(told).toEqual([]);
  // As the watchdog had noted it, at most two seconds before.
  expect(jumps).toHaveLength(2);
  expect(jumps[1]![1]).toBeGreaterThanOrEqual(jumps[1]![0] - 2);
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
    setTimeout(() => video.pause(), 99_000);
    const { told, jumps, time } = await playOver(() => 2000, { start: 1200, seek: 3600, running });
    expect(told).toEqual([]);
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

describe('a stream that ends in an ad break', () => {
  beforeEach(() => {
    ad = (seconds) => seconds >= 100;
    endsAt = () => 130;
    // The picture never moves here, and a paused one counts as having reached the break. That is some seconds
    // after the live edge, so the second source was read in its own break.
    setTimeout(() => video.pause(), 106_000);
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

describe('a stream nobody can see', () => {
  /** A video whose picture moves and has all it needs, in a window as Chromium treats it (measured on macOS). */
  class SeenVideo extends FakeVideo {
    muted = true;
    loaded: Buffered = nothing;
    private pausedByWindow = false;

    override get readyState() {
      return 4;
    }
    override get buffered() {
      return this.loaded;
    }
    /** By itself, not by a jump. */
    move(seconds: number): void {
      if (!this.paused && this.loaded !== nothing) this.time += seconds;
    }

    override play = async () => {
      if (!this.paused) return;
      this.paused = false;
      this.tell('play');
      if (document.hidden) this.unseen();
    };
    override pause = () => {
      this.pausedByWindow = false;
      if (this.paused) return;
      this.paused = true;
      this.tell('pause');
    };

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
    private tell(event: string): void {
      setTimeout(() => this.dispatchEvent(new Event(event)), 0);
    }
  }

  let seenVideo: SeenVideo;
  let hiddenSince: number;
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
  /** To within a segment of the stream. */
  const near = (value: number, expected: number) => expect(Math.abs(value - expected)).toBeLessThan(2);
  const causes = (told: { cause: string }[]) => told.map((event) => event.cause);

  beforeEach(() => {
    seenVideo = new SeenVideo();
    video = seenVideo;
    hiddenSince = Infinity;
    segment = () => {
      seenVideo.loaded = { length: 1, start: () => 0, end: () => 1e6 };
      return 200;
    };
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
  });

  it('goes on at the live edge once the window is back', async () => {
    const before = behindAt(29);
    at(30, hide);
    const unseen = behindAt(629);
    at(630, show);
    const after = behindAt(632);
    expect(await play('live', 900)).toEqual([]);
    expect((await unseen) - (await before)).toBeGreaterThan(595);
    near((await after) - (await before), 0);
    near(behind() - (await before), 0);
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
    near(behind() - (await before), 0);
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
    near(behind() - (await between), 110);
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
    near(behind() - (await before), 110);
  });

  it('plays on with sound, without a jump', async () => {
    seenVideo.muted = false;
    const before = behindAt(29);
    at(30, hide);
    const unseen = behindAt(299);
    at(300, show);
    await play('live', 302);
    near(await unseen, await before);
    near(behind(), await before);
  });

  it('keeps the place in a video', async () => {
    at(10, hide);
    at(300, show);
    await play('vod', 302);
    expect(seenVideo.currentTime).toBeGreaterThan(10);
    expect(seenVideo.currentTime).toBeLessThan(13);
  });

  it('tells nothing of an ad break that came and went meanwhile', async () => {
    ad = (seconds) => seconds >= 100 && seconds < 160;
    const before = behindAt(29);
    at(30, hide);
    at(400, show);
    expect(await play('live', 402)).toEqual([]);
    // The filter took the 60 s of ads out of the stream.
    near(behind() - (await before), 60);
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
    expect(seenVideo.paused).toBe(false);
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
    it(`goes on from the second source at once when the viewer has paused it ${way}`, async () => {
      ad = (seconds, session) => session === 'channel-primary' && seconds >= 70 && seconds < 250;
      choose();
      at(20, hide);
      at(50, () => seenVideo.pause());
      at(110, () => void seenVideo.play());
      const told = await play('live', 130);
      expect(causes(told)).toEqual(['second source']);
      expect(told[0]!.at).toBeLessThan(80);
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
    near(behind() - (await before), 80);
  });

  it('ends a hidden ad break in time, though the timers come once a minute', async () => {
    secondSource = false;
    ad = (seconds) => seconds >= 60 && seconds < 160;
    at(70, hide);
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['hide', 'resume']);
    expect(told[1]!.at).toBeGreaterThan(160);
    expect(told[1]!.at).toBeLessThan(170);
  });

  it('does so, too, when hls.js has stopped after a failure in the break', async () => {
    secondSource = false;
    ad = (seconds) => seconds >= 60 && seconds < 160;
    playlistAnswer = (session) => (session === 'channel-primary' && now() > 80 && now() < 86 ? 404 : 200);
    at(70, hide);
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['hide', 'resume']);
    expect(told[1]!.at).toBeGreaterThan(160);
    expect(told[1]!.at).toBeLessThan(170);
  });

  it('says in time that the stream is over when it ends in a hidden ad break', async () => {
    ad = (seconds) => seconds >= 60;
    endsAt = () => 130;
    at(70, hide);
    const told = await play('live', 300);
    expect(causes(told)).toEqual(['hide', 'over']);
    expect(told[1]!.at).toBeGreaterThan(130);
    expect(told[1]!.at).toBeLessThan(140);
  });

  for (const [way, clear] of [
    ['second source', 'channel-backup'],
    ['other channel', 'other-primary'],
  ]) {
    it(`leaves a hidden ad break for the ${way} in time, too, which then waits for the return`, async () => {
      adSwitch = true;
      ad = (seconds, session) => seconds >= 60 && (session !== clear || seconds < 200);
      at(70, hide);
      const told = await play('live', 300);
      expect(causes(told)).toEqual(['hide', 'resume', way]);
      expect(told[2]!.at).toBeGreaterThan(200);
      expect(told[2]!.at).toBeLessThan(230);
      expect(seenVideo.paused).toBe(true);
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
    at(40, hide);
    at(630, show);
    expect(await play('live', 800)).toEqual([]);
  });

  it('plays the last seconds of a stream that ended meanwhile, as in a window that can be seen', async () => {
    endsAt = () => 300;
    at(30, hide);
    at(900, show);
    expect(await play('live', 902)).toEqual([]);
    // Its last segment ends at 330 on the picture's clock, which began with 30 s of stream.
    expect(seenVideo.currentTime).toBeGreaterThan(320);
    expect(seenVideo.currentTime).toBeLessThan(332);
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
      segment = (seconds) => {
        seenVideo.loaded = { length: 1, start: () => 0, end: () => 200 };
        return seconds > 300 ? answer : 200;
      };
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
        seenVideo.loaded = { length: 1, start: () => 0, end: () => 200 };
        return seconds > endsAt(session) ? 404 : 200;
      };
      at(100, hide);
      at(600, show);
    });

    it('goes back to the first source, which goes on', async () => {
      expect(causes(await play('live', 800))).toEqual(['second source']);
      expect(seenVideo.paused).toBe(false);
      expect(loads).toBe('channel-primary');
    });

    it('says that the stream is over when the first source ended too', async () => {
      endsAt = () => 400;
      expect(causes(await play('live', 800))).toEqual(['second source', 'over']);
      expect(seenVideo.paused).toBe(true);
    });

    it('says so too when the first source can no longer be read', async () => {
      playlistAnswer = (session) => (session === 'channel-primary' && now() > 400 ? 404 : 200);
      expect(causes(await play('live', 800))).toEqual(['second source', 'over']);
    });
  });
});

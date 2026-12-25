// The stall watchdog in the engine itself, with the real hls.js in fake time: what hls.js reports, or
// keeps to itself, reaches the rule (StallWatch, tests/playbackFailure.test.ts), and the ladder ends
// in the error screen. Twitch and the browser are stubs: the segments hold sound alone, and unless a
// test says otherwise the picture never has anything left to play – the harshest case for a stream
// that is well.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EngineCallbacks } from '../src/renderer/src/player/engine';

/**
 * An HTTP status, or null for a refused request, which fails at once; a segment's request may also stay
 * without a word, get an answer that begins and never ends, or one that holds rubbish.
 */
type Answer = number | null;
type SegmentAnswer = Answer | 'silence' | 'unfinished' | 'rubbish';
let segment: (seconds: number) => SegmentAnswer;
let audioPlaylist: Answer;
/** How long Twitch takes to answer a playlist's request (ms). */
let playlistMs: number;
/** The newest segments that Twitch lists from `from` to `to` (s) are ads, which the filter removes. */
let adBreak: { from: number; to: number };
let quality: 'auto' | 'audio';
/** The browser hands the media source over; it does not for a window that was never shown. */
let opens: boolean;
/** How many seconds the picture still has to play, whatever is loaded. */
let ahead: (seconds: number) => number;
let video: FakeVideo;
let startedAt: number;
const now = () => (Date.now() - startedAt) / 1000;

const rubbish = new Uint8Array(400);
/** Two seconds of silence, as AAC frames (ADTS) that hls.js can take apart. */
const sound = new Uint8Array(94 * 16).map((_byte, i) => [0xff, 0xf1, 0x4c, 0x80, 0x02, 0x1f, 0xfc][i % 16] ?? 0);

const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p"
https://video.ttvnw.net/720p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"
https://video.ttvnw.net/audio.m3u8`;

/** 30 s of a live stream that goes on, or a whole video. */
function playlist(live: boolean): string {
  const first = live ? 1000 + Math.floor(now() / 2) : 0;
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${first}`];
  for (let n = first; n < first + 15; n++) {
    const listedAt = (n - 1014) * 2;
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(startedAt + listedAt * 1000).toISOString()}`);
    lines.push(`#EXTINF:2.000,${listedAt >= adBreak.from && listedAt < adBreak.to ? 'Amazon' : 'live'}`);
    lines.push(`https://video.ttvnw.net/${n}.ts`);
  }
  return [...lines, ...(live ? [] : ['#EXT-X-ENDLIST'])].join('\n');
}

const nothing = { length: 0, start: () => 0, end: () => 0 };

class FakeVideo extends EventTarget {
  paused = true;
  duration = Infinity;
  textTracks = Object.assign(new EventTarget(), { length: 0 });
  play = async () => void (this.paused = false);
  pause = () => void (this.paused = true);
  load = () => undefined;
  removeAttribute = () => undefined;
  querySelectorAll = () => [];
  getBoundingClientRect = () => ({ width: 1280, height: 720 });
  private time = 0;
  get readyState() {
    return ahead(now()) > 0 ? 4 : 1;
  }
  get buffered() {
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
  buffered = { length: 1, start: () => 0, end: () => 1e6 };
  appendBuffer = () => {
    this.updating = true;
    setTimeout(() => {
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    }, 1);
  };
  remove = this.appendBuffer;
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
    if (!opens) return;
    setTimeout(() => {
      this.readyState = 'open';
      this.dispatchEvent(new Event('sourceopen'));
    }, 1);
  }
}

/** A live stream's segments, which hls.js loads itself. */
class FakeRequest {
  readyState = 1;
  status = 0;
  response: ArrayBuffer | null = null;
  onreadystatechange: (() => void) | null = null;
  open = () => undefined;
  abort = () => void (this.onreadystatechange = null);
  getAllResponseHeaders = () => '';
  send = () => {
    const answer = segment(now());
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
  playback: async () => 'https://usher.ttvnw.net/master.m3u8',
  playlist: async (url: string) => {
    if (url.includes('usher')) return { status: 200, text: master };
    if (playlistMs) await new Promise((resolve) => setTimeout(resolve, playlistMs));
    if (!url.includes('audio')) return { status: 200, text: playlist(live) };
    if (audioPlaylist === null) throw new Error('no answer');
    return { status: audioPlaylist, text: audioPlaylist === 200 ? playlist(live) : '' };
  },
  segment: async () => {
    const answer = segment(now());
    // The main process gives a request up after 30 s.
    const wait = answer === 'silence' || answer === 'unfinished' ? 30_000 : 500;
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (answer === 'rubbish') return { status: 200, data: rubbish.slice() };
    if (typeof answer !== 'number') throw new Error('no answer');
    return { status: answer, data: answer === 200 ? sound.slice() : null };
  },
});

/** Plays for that many seconds and returns what the page was told: `filter` for the filter's failure. */
async function play(kind: 'live' | 'vod', seconds: number): Promise<{ at: number; cause: string }[]> {
  vi.stubGlobal('lurk', {
    settings: {
      get: async () => ({ blocker: { enabled: true }, player: { adSwitch: false, quality, lowLatency: true } }),
    },
    blocker: { state: async () => ({ user: { text: '' } }) },
    twitch: twitch(kind === 'live'),
  });
  const { PlayerEngine } = await import('../src/renderer/src/player/engine');
  const told: { at: number; cause: string }[] = [];
  const callbacks: EngineCallbacks = {
    onPreroll: () => undefined,
    onPlaying: () => undefined,
    onLevels: () => undefined,
    onLevel: () => undefined,
    onFatal: (cause) => told.push({ at: now(), cause }),
    onFilterFailed: () => told.push({ at: now(), cause: 'filter' }),
  };
  const engine = new PlayerEngine(video as unknown as HTMLVideoElement, callbacks);
  void engine.start(kind === 'live' ? { kind, login: 'channel' } : { kind, id: '1' });
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  engine.destroy();
  return told;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  startedAt = Date.now();
  segment = () => 200;
  audioPlaylist = 200;
  playlistMs = 0;
  adBreak = { from: 0, to: 0 };
  quality = 'auto';
  opens = true;
  ahead = () => 0;
  video = new FakeVideo();
  vi.stubGlobal('self', globalThis);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('location', new URL('lurk://app/index.html'));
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
    audioPlaylist = answer;
    const told = await play('live', 300);
    expect(told.map((event) => event.cause)).toEqual(['filter', 'playlistStalled']);
    expect(told[1]!.at).toBeLessThan(100);
  });
}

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
    expect(told[0]!.at - since()).toBeGreaterThanOrEqual(45);
    expect(told[0]!.at - since()).toBeLessThan(48);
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
  adBreak = { from: 42, to: 76 };
  const asked: SegmentAnswer[] = [];
  segment = (seconds) => {
    asked.push(seconds >= 40 && seconds < adBreak.to ? 'unfinished' : 200);
    return asked.at(-1)!;
  };
  expect(await play('live', 200)).toEqual([]);
  expect(asked.filter((answer) => answer === 'unfinished')).toHaveLength(1);
  expect(asked.at(-1)).toBe(200);
});

// The watchdog may look before the network has answered again.
it('a stream that plays on after sleep is no failure', async () => {
  playlistMs = 300;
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

it('nothing is asked for in a window that was never shown, and that is no failure', async () => {
  opens = false;
  expect(await play('live', 300)).toEqual([]);
});

it('segments that fail while the stream is paused are no failure', async () => {
  segment = () => null;
  setTimeout(() => video.pause(), 20_000);
  expect(await play('live', 300)).toEqual([]);
});

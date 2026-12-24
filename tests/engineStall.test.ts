// The stall watchdog in the engine itself, with the real hls.js in fake time: what hls.js reports, or
// keeps to itself, reaches the rule (StallWatch, tests/playbackFailure.test.ts), and the ladder ends
// in the error screen. Twitch and the browser are stubs: the segments hold sound alone, and the
// picture never has anything left to play – the harshest case for a stream that is well.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EngineCallbacks } from '../src/renderer/src/player/engine';

/** An HTTP status, or null for no answer. */
type Answer = number | null;
let segment: (seconds: number) => Answer;
let audioPlaylist: Answer;
let quality: 'auto' | 'audio';
/** The browser hands the media source over; it does not for a window that was never shown. */
let opens: boolean;
let video: FakeVideo;
let startedAt: number;
const now = () => (Date.now() - startedAt) / 1000;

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
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:2', `#EXT-X-MEDIA-SEQUENCE:${first}`];
  for (let n = first; n < first + 15; n++) lines.push('#EXTINF:2.000,live', `https://video.ttvnw.net/${n}.ts`);
  return [...lines, ...(live ? [] : ['#EXT-X-ENDLIST'])].join('\n');
}

const nothing = { length: 0, start: () => 0, end: () => 0 };

class FakeVideo extends EventTarget {
  paused = true;
  currentTime = 0;
  readyState = 1;
  buffered = nothing;
  textTracks = Object.assign(new EventTarget(), { length: 0 });
  play = async () => void (this.paused = false);
  pause = () => void (this.paused = true);
  load = () => undefined;
  removeAttribute = () => undefined;
  querySelectorAll = () => [];
  getBoundingClientRect = () => ({ width: 1280, height: 720 });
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
    setTimeout(() => {
      this.status = segment(now()) ?? 0;
      this.response = this.status === 200 ? sound.slice().buffer : null;
      this.readyState = 4;
      this.onreadystatechange?.();
    }, 50);
  };
}

/** What the main process fetches: playlists, and a video's segments. */
const twitch = (live: boolean) => ({
  playback: async () => 'https://usher.ttvnw.net/master.m3u8',
  playlist: async (url: string) => {
    if (url.includes('usher')) return { status: 200, text: master };
    if (!url.includes('audio')) return { status: 200, text: playlist(live) };
    if (audioPlaylist === null) throw new Error('no answer');
    return { status: audioPlaylist, text: audioPlaylist === 200 ? playlist(live) : '' };
  },
  segment: async () => {
    const status = segment(now());
    if (status === null) throw new Error('no answer');
    return { status, data: status === 200 ? sound.slice() : null };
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
  await engine.start(kind === 'live' ? { kind, login: 'channel' } : { kind, id: '1' });
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  engine.destroy();
  return told;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  startedAt = Date.now();
  segment = () => 200;
  audioPlaylist = 200;
  quality = 'auto';
  opens = true;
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

// The same cases as the macOS self-test ("M3U8-Parser", "Werbeerkennung in der Playlist",
// "HLS-Werbefilter (m3u-prune) mit stabilen Nummern"), so both ports compute the same thing.

import { describe, expect, it } from 'vitest';
import { HlsPruner } from '@shared/hlsPruner';
import {
  currentAdStart,
  edgeHasAd,
  estimatedAdEnd,
  isAdFree,
  isMasterPlaylist,
  parseMaster,
  parseMedia,
  pickVariant,
} from '@shared/m3u8';
import { waitForPreroll } from '@shared/preroll';
import {
  audioOnlyLevel,
  candidateQuality,
  entryUrl,
  levelIndexFor,
  menuEntryFor,
  pickQuality,
  qualityMaxHeight,
  qualityMenu,
  secondSourceHeight,
  warmVariant,
} from '@shared/quality';

describe('M3U8 parser', () => {
  it('reads variants in the right order', () => {
    const sample = `#EXTM3U
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=8226154,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000
https://example.com/source.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="audio_only",NAME="Audio Only",AUTOSELECT=NO,DEFAULT=NO
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"
https://example.com/audio.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=3422999,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000
https://example.com/720.m3u8`;
    const variants = parseMaster(sample, 'https://example.com/master.m3u8');
    expect(variants.map((v) => v.name)).toEqual(['1080p60', '720p60', 'audio_only']);
    expect(variants[0]!.isSource).toBe(true);
    expect(variants[0]!.height).toBe(1080);
    expect(pickVariant(variants, 720)?.name).toBe('720p60');
    expect(pickVariant(variants, 360)?.name).toBe('720p60');
    // The macOS self-test's preference lines.
    expect(pickQuality('720', variants)?.name).toBe('720p60');
    expect(pickQuality('audio', variants)?.name).toBe('audio_only');
  });
});

describe('preferred quality', () => {
  const variants = parseMaster(
    `#EXTM3U
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=8226154,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000
https://example.com/source.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=3422999,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000
https://example.com/720p60.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p30",NAME="720p",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=2373000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p30",FRAME-RATE=30.000
https://example.com/720p30.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="480p30",NAME="480p",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=1427999,RESOLUTION=852x480,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="480p30",FRAME-RATE=30.000
https://example.com/480p30.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="audio_only",NAME="audio_only",AUTOSELECT=NO,DEFAULT=NO
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"
https://example.com/audio.m3u8`,
    'https://example.com/master.m3u8',
  );

  it('picks a variant as the macOS app does', () => {
    // Automatisch plays the adaptive master.
    expect(pickQuality('auto', variants)).toBeNull();
    expect(pickQuality('source', variants)?.isSource).toBe(true);
    expect(pickQuality('1080', variants)?.name).toBe('1080p60');
    // The highest bandwidth that fits: 720p60 before 720p30.
    expect(pickQuality('720', variants)?.name).toBe('720p60');
    expect(pickQuality('480', variants)?.name).toBe('480p');
    // Nothing fits: the smallest video variant, never audio.
    expect(pickQuality('360', variants)?.name).toBe('480p');
    expect(pickQuality('160', variants)?.name).toBe('480p');
    expect(pickQuality('audio', variants)?.url).toBe('https://example.com/audio.m3u8');
  });

  it('falls back like the macOS app when a variant is missing', () => {
    const video = variants.filter((variant) => variant.name !== 'audio_only');
    // No audio-only variant: the master plays.
    expect(pickQuality('audio', video)).toBeNull();
    // No source mark: the highest bandwidth.
    expect(pickQuality('source', video.slice(1))?.name).toBe('720p60');
    expect(pickQuality('720', [])).toBeNull();
    expect(pickQuality('source', [])).toBeNull();
  });

  it("takes the marked source and the first of equals (Swift's first(where:), max(by:), min(by:))", () => {
    const variant = (name: string, height: number, bandwidth: number, isSource = false) => ({
      name,
      isSource,
      height,
      bandwidth,
      url: `https://example.com/${name}.m3u8`,
    });
    // "Quelle" is the marked variant, also when another one has the higher bandwidth.
    const marked = [variant('wide', 720, 9_000_000), variant('source', 1080, 6_000_000, true)];
    expect(pickQuality('source', marked)?.name).toBe('source');
    expect(warmVariant('source', marked)?.name).toBe('source');
    // Equal bandwidths: the first of them – up to a height, without a source mark, and the smallest
    // when nothing fits.
    const twins = [
      variant('720-first', 720, 3_000_000),
      variant('720-second', 720, 3_000_000),
      variant('360-first', 360, 600_000),
      variant('360-second', 360, 600_000),
    ];
    expect(pickQuality('720', twins)?.name).toBe('720-first');
    expect(pickQuality('480', twins)?.name).toBe('360-first');
    expect(pickQuality('source', twins)?.name).toBe('720-first');
    expect(pickQuality('160', twins)?.name).toBe('360-first');
    expect(warmVariant('auto', twins)?.name).toBe('720-first');
    // The other session, equal in height and bandwidth: the first of them too.
    expect(warmVariant('auto', twins, 720)?.name).toBe('720-first');
    expect(warmVariant('160', twins, 480)?.name).toBe('360-first');
  });

  it('knows its picture height and what the ad-break switch plays', () => {
    expect(qualityMaxHeight('auto')).toBeNull();
    expect(qualityMaxHeight('source')).toBeNull();
    expect(qualityMaxHeight('audio')).toBe(360);
    expect(qualityMaxHeight('480')).toBe(480);
    expect(qualityMaxHeight('160')).toBe(160);
    expect(candidateQuality('auto')).toBe('720');
    expect(candidateQuality('audio')).toBe('720');
    expect(candidateQuality('source')).toBe('source');
    expect(candidateQuality('480')).toBe('480');
  });

  it("reads and plays an ad-break switch channel in the preference's variant (WarmChannel.open)", () => {
    // "Automatisch" and "Nur Audio" take 720p, the highest bandwidth of that height.
    expect(warmVariant('auto', variants)?.url).toBe('https://example.com/720p60.m3u8');
    expect(warmVariant('audio', variants)?.url).toBe('https://example.com/720p60.m3u8');
    // Any other choice is the preference's own pick.
    expect(warmVariant('source', variants)?.isSource).toBe(true);
    expect(warmVariant('1080', variants)?.name).toBe('1080p60');
    expect(warmVariant('480', variants)?.name).toBe('480p');
    // Nothing that small: the smallest video variant, never audio.
    expect(warmVariant('160', variants)?.name).toBe('480p');
    // A channel without 720p under "Automatisch": the next lower one, else the smallest.
    const without720 = variants.filter((variant) => variant.height !== 720);
    expect(warmVariant('auto', without720)?.name).toBe('480p');
    expect(warmVariant('auto', without720.slice(0, 1))?.name).toBe('1080p60');
    // Only audio, or nothing: no variant, the channel is left out.
    expect(
      warmVariant(
        'auto',
        variants.filter((variant) => variant.name === 'audio_only'),
      ),
    ).toBeNull();
    expect(warmVariant('480', [])).toBeNull();
  });

  it("reads the playing channel's other session in the height that plays (startBackup)", () => {
    // The chosen height: the tallest variant up to it, the higher bandwidth among equals.
    expect(warmVariant('auto', variants, secondSourceHeight(720, variants))?.url).toBe(
      'https://example.com/720p60.m3u8',
    );
    expect(warmVariant('480', variants, secondSourceHeight(480, variants))?.name).toBe('480p');
    // Between two heights: the taller one below it, whatever the preference says.
    expect(warmVariant('source', variants, 600)?.name).toBe('480p');
    // "Automatisch": the master's tallest, so the source.
    expect(secondSourceHeight(null, variants)).toBe(1080);
    expect(warmVariant('auto', variants, secondSourceHeight(null, variants))?.isSource).toBe(true);
    // The height first, then the bandwidth: a taller variant wins over a wider one.
    const odd = [
      { name: 'wide', isSource: false, height: 480, bandwidth: 9_000_000, url: 'https://example.com/wide.m3u8' },
      { name: 'tall', isSource: false, height: 720, bandwidth: 1_000_000, url: 'https://example.com/tall.m3u8' },
    ];
    expect(warmVariant('auto', odd, 1080)?.name).toBe('tall');
    // Smaller than every variant: the preference decides (720p for "Automatisch", else the smallest).
    expect(warmVariant('auto', variants, 144)?.url).toBe('https://example.com/720p60.m3u8');
    expect(warmVariant('160', variants, 144)?.name).toBe('480p');
    // A master without heights has none to match: the preference decides.
    const plain = variants.map((variant) => ({ ...variant, height: null }));
    expect(secondSourceHeight(null, plain)).toBeNull();
    expect(warmVariant('auto', plain, secondSourceHeight(null, plain))?.name).toBe('1080p60');
  });
});

describe('the bar\'s quality menu and "Nur Audio"', () => {
  // Twitch's order is not the menu's: the audio-only variant comes first here, as it may in a master.
  const variants = parseMaster(
    `#EXTM3U
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="audio_only",NAME="audio_only",AUTOSELECT=NO,DEFAULT=NO
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"
https://example.com/audio.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="160p30",NAME="160p",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="160p30",FRAME-RATE=30.000
https://example.com/160p30.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=8226154,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000
https://example.com/source.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=3422999,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000
https://example.com/720p60.m3u8`,
    'https://example.com/master.m3u8',
  );
  const master = { url: 'https://example.com/master.m3u8', variants };

  it('lists the video variants by bandwidth, then "Nur Audio" last (TwitchAPI.swift:801-804)', () => {
    const menu = qualityMenu(variants);
    expect(menu.map((entry) => entry.name)).toEqual(['1080p60', '720p60', '160p', 'audio_only']);
    // The video entries are keyed by their place, "Nur Audio" by its own sentinel – never -1, which
    // is "Automatisch", and never a place, so the chosen level stays a number either way.
    expect(menu.map((entry) => entry.index)).toEqual([0, 1, 2, audioOnlyLevel]);
    expect(audioOnlyLevel).toBe(-2);
    expect(menu[0]).toEqual({ index: 0, name: '1080p60', height: 1080, bitrate: 8226154, isSource: true });
    expect(menu.at(-1)).toEqual({
      index: audioOnlyLevel,
      name: 'audio_only',
      height: null,
      bitrate: 160000,
      isSource: false,
    });
    // A master without an audio-only variant offers no "Nur Audio".
    const video = variants.filter((variant) => variant.name !== 'audio_only');
    expect(qualityMenu(video).map((entry) => entry.index)).toEqual([0, 1, 2]);
    expect(qualityMenu([])).toEqual([]);
  });

  it('matches the levels of hls.js to the menu and back, by bandwidth, else by height', () => {
    const menu = qualityMenu(variants);
    // hls.js's levels of the same session: by bandwidth, in hls.js's own order.
    const levels = [
      { bitrate: 230000, height: 160 },
      { bitrate: 3422999, height: 720 },
      { bitrate: 8226154, height: 1080 },
    ];
    expect(menuEntryFor(menu, levels[1]!)?.name).toBe('720p60');
    expect(levelIndexFor(levels, menu[0]!)).toBe(2);
    expect(levelIndexFor(levels, menu[2]!)).toBe(0);
    // The second session of the stream may differ in bandwidth: its height decides – the widest level.
    const other = [
      { bitrate: 3000000, height: 720 },
      { bitrate: 3500000, height: 720 },
      { bitrate: 8000000, height: 1080 },
    ];
    expect(menuEntryFor(menu, other[0]!)?.name).toBe('720p60');
    expect(levelIndexFor(other, menu[1]!)).toBe(1);
    // Neither: automatic, and no entry. "Nur Audio" is never a level: hls.js's single level of the
    // audio-only playlist (bitrate and height 0) finds none.
    expect(levelIndexFor(other, menu[2]!)).toBe(-1);
    expect(levelIndexFor(levels, menu.at(-1)!)).toBe(-1);
    expect(menuEntryFor(menu, { bitrate: 0, height: 0 })).toBeNull();
    expect(menuEntryFor(menu, { bitrate: 160000, height: 0 })).toBeNull();
  });

  it('gives hls.js the audio-only playlist for "Nur Audio", else the master', () => {
    expect(entryUrl(master, true)).toBe('https://example.com/audio.m3u8');
    expect(entryUrl(master, false)).toBe(master.url);
    // No audio-only variant: the master, as the macOS app plays it when the pick finds none.
    const video = { ...master, variants: variants.filter((variant) => variant.name !== 'audio_only') };
    expect(entryUrl(video, true)).toBe(master.url);
  });

  it('tells a master from a media playlist, so the audio-only playlist given as the source is filtered', () => {
    // hls.js asks for the playlist it is given as a "manifest": the loader filters it unless it is a master.
    expect(isMasterPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=160000\nhttps://example.com/audio.m3u8')).toBe(true);
    expect(isMasterPlaylist('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:2.000,live\nhttps://example.com/1.ts')).toBe(
      false,
    );
  });
});

const adSample = `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-11-11T20:00:04.000Z",DURATION=30.000
#EXT-X-PROGRAM-DATE-TIME:2026-11-11T20:00:00.000Z
#EXTINF:2.000,live
https://example.com/100.ts
#EXTINF:2.000,live
https://example.com/101.ts
#EXT-X-DISCONTINUITY
#EXT-X-PROGRAM-DATE-TIME:2026-11-11T20:00:04.000Z
#EXTINF:2.000,Amazon|123
https://example.com/102.ts
#EXTINF:2.000,Amazon|123
https://example.com/103.ts`;

describe('ad detection', () => {
  it('finds ad segments, start and end', () => {
    const playlist = parseMedia(adSample, 'https://example.com/a.m3u8');
    expect(playlist.segments.map((s) => s.sequence)).toEqual([100, 101, 102, 103]);
    expect(playlist.segments.map((s) => s.isAd)).toEqual([false, false, true, true]);
    expect(edgeHasAd(playlist)).toBe(true);
    expect(isAdFree(playlist, 4)).toBe(false);
    expect(currentAdStart(playlist)).toBe(Date.parse('2026-11-11T20:00:04.000Z'));
    expect(estimatedAdEnd(playlist)).toBe(Date.parse('2026-11-11T20:00:34.000Z'));
    const clean = parseMedia(
      adSample.replaceAll('Amazon|123', 'live').replaceAll('twitch-stitched-ad', 'x').replaceAll('stitched-ad-1', 'y'),
      'https://example.com/a.m3u8',
    );
    expect(isAdFree(clean, 8)).toBe(true);
    expect(edgeHasAd(clean)).toBe(false);
  });
});

function playlist(sequence: number, entries: [string, string][], discontinuityBefore: string[] = []): string {
  let text = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n`;
  text +=
    '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-11-11T20:00:00Z",DURATION=6.0\n';
  for (const [title, uri] of entries) {
    if (discontinuityBefore.includes(uri)) text += '#EXT-X-DISCONTINUITY\n';
    text += `#EXT-X-PROGRAM-DATE-TIME:2026-11-11T20:00:00.000Z\n#EXTINF:2.000,${title}\nhttps://cdn.example/${uri}.ts\n`;
  }
  return text;
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const live = (from: number, to: number): [string, string][] => range(from, to).map((n) => ['live', `a${n}`]);
const ads = (from: number, to: number): [string, string][] => range(from, to).map((n) => ['Amazon|42', `x${n}`]);
const base = 'https://example.ttvnw.net/v1/playlist/abc.m3u8';

describe('HLS ad filter (m3u-prune) with stable numbers', () => {
  it('removes ads, keeps numbers stable, marks the cut and is never empty', () => {
    const pruner = new HlsPruner();
    const inputs = [
      playlist(100, live(100, 104)),
      playlist(102, [...live(102, 104), ...ads(105, 107)], ['x105']),
      playlist(105, [...ads(105, 107), ...live(108, 110)], ['x105', 'a108']),
      playlist(107, [...ads(107, 107), ...live(108, 112)], ['a108']),
      playlist(110, live(110, 114)),
    ];
    const virtualOf = new Map<string, number>();
    let lastSequence = Number.MIN_SAFE_INTEGER;
    let removed = 0;
    let breaks = 0;
    const outputs: string[] = [];
    for (const input of inputs) {
      const result = pruner.prune(input, base);
      removed += result.report.removedSegments;
      breaks += result.report.startedBreak ? 1 : 0;
      outputs.push(result.text);
      const lines = result.text.split('\n');
      const sequence = Number.parseInt(lines.find((l) => l.startsWith('#EXT-X-MEDIA-SEQUENCE:'))!.slice(22), 10);
      expect(sequence).toBeGreaterThanOrEqual(lastSequence);
      lastSequence = sequence;
      expect(result.text).not.toContain('/x1');
      expect(result.text).not.toContain('Amazon');
      expect(result.text).not.toContain('stitched-ad');
      const uris = lines.filter((l) => l.startsWith('https://'));
      expect(uris.length).toBeGreaterThan(0);
      uris.forEach((uri, offset) => {
        const name = uri.split('/').at(-1)!.slice(0, -3);
        const known = virtualOf.get(name);
        if (known !== undefined) expect(known).toBe(sequence + offset);
        virtualOf.set(name, sequence + offset);
      });
    }
    expect(virtualOf.get('a108')).toBe((virtualOf.get('a104') ?? 0) + 1);
    expect(outputs[2]).toContain(
      '#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME:2026-11-11T20:00:00.000Z\n#EXTINF:2.000,live\nhttps://cdn.example/a108.ts',
    );
    expect(outputs[4]).toContain('#EXT-X-DISCONTINUITY-SEQUENCE:1');
    expect(outputs[4]).not.toContain('#EXT-X-DISCONTINUITY\n');
    expect(removed).toBe(3);
    expect(breaks).toBe(1);
    expect(new HlsPruner().prune(playlist(200, ads(200, 203)), base).isEmpty).toBe(true);
  });

  it('removes only the pre-roll in leading-only mode (the macOS app mode)', () => {
    const leading = new HlsPruner(true);
    const start = leading.prune(playlist(300, [...ads(300, 302), ...live(303, 305)], ['a303']), base);
    expect(start.text).not.toContain('/x30');
    expect(start.text).toContain('#EXT-X-MEDIA-SEQUENCE:303');
    const later = leading.prune(playlist(304, [...live(304, 306), ...ads(307, 307)]), base);
    expect(later.text).toContain('/x307');
    expect(later.text).toContain('#EXT-X-MEDIA-SEQUENCE:304');
  });
});

describe('pre-roll wait', () => {
  it('starts at once without an ad and waits for two content segments after one', async () => {
    const clean = adSample
      .replaceAll('Amazon|123', 'live')
      .replaceAll('twitch-stitched-ad', 'x')
      .replaceAll('stitched-ad-1', 'y');
    const noAd = await waitForPreroll('https://example.com/a.m3u8', {
      fetchText: async () => ({ status: 200, text: clean }),
      sleep: async () => {},
    });
    expect(noAd.waitedSeconds).toBeNull();
    expect(noAd.rounds).toBe(1);

    // Ad for three rounds, then one content segment (not enough), then two.
    const oneLive = adSample.replace('Amazon|123\nhttps://example.com/103.ts', 'live\nhttps://example.com/103.ts');
    const answers = [adSample, adSample, adSample, oneLive, clean];
    let clock = 0;
    const withAd = await waitForPreroll('https://example.com/a.m3u8', {
      fetchText: async () => ({ status: 200, text: answers.shift() ?? clean }),
      sleep: async (seconds) => {
        clock += seconds * 1000;
      },
      now: () => clock,
    });
    expect(withAd.rounds).toBe(5);
    expect(withAd.waitedSeconds).not.toBeNull();
    expect(withAd.expectedEnd).toBe(Date.parse('2026-11-11T20:00:34.000Z'));
  });
});

describe('videos (VODs)', () => {
  it('keeps untitled video segments: only titled ones that are not "live" are ads', () => {
    const vod = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-PLAYLIST-TYPE:EVENT',
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXTINF:10.000,',
      '0.ts',
      '#EXTINF:10.000,',
      '1.ts',
      '#EXTINF:8.051,',
      '2.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const result = new HlsPruner().prune(vod, 'https://example.cloudfront.net/x/chunked/index-dvr.m3u8');
    expect(result.text.match(/#EXTINF/g)).toHaveLength(3);
    expect(result.text).toContain('#EXT-X-ENDLIST');
  });
});

import { describe, expect, it } from 'vitest';
import {
  adStep,
  BreakStart,
  candidateIsClear,
  channelInPicture,
  endsBeforeReached,
  newerDetourTitle,
  otherSourceIsClear,
  pickClipSlugs,
  switchStep,
} from '../src/shared/adBreaks';
import { parseBlockerEvent } from '../src/shared/blocker';
import { parseMedia } from '../src/shared/m3u8';
import { normalizeSettings } from '../src/shared/settings';

const start = Date.parse('2026-11-23T20:00:00.000Z');

/** A live playlist of 2 s segments: "c" real content, "a" an ad (with Twitch's ad marker). */
function playlist(pattern: string, adDuration: number | null = 30) {
  const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:1'];
  const firstAd = pattern.indexOf('a');
  if (firstAd >= 0) {
    const at = new Date(start + firstAd * 2000).toISOString();
    lines.push(
      `#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${at}"${
        adDuration === null ? '' : `,DURATION=${adDuration}`
      }`,
    );
  }
  [...pattern].forEach((kind, index) => {
    lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + index * 2000).toISOString()}`);
    lines.push(`#EXTINF:2.000,${kind === 'a' ? 'Amazon|1' : 'live'}`);
    lines.push(`https://edge.example/${kind}${index}.ts`);
  });
  return parseMedia(lines.join('\n'), 'https://edge.example/index.m3u8');
}

const now = start + 60_000;
const fresh = (pattern: string) => ({ playlist: playlist(pattern), readAt: now - 1000 });

describe('ad breaks while playing', () => {
  it('waits while playback has not reached the ad yet', () => {
    const step = adStep({
      hiding: false,
      playing: playlist('ccccaa'),
      other: null,
      adStart: start + 8000,
      playbackDate: start + 3 * 2000,
      now,
    });
    expect(step).toEqual({ action: 'none' });
  });

  it('hides once playback reaches the ad, with its expected end', () => {
    const step = adStep({
      hiding: false,
      playing: playlist('ccccaa'),
      other: null,
      adStart: start + 8000,
      playbackDate: start + 8 * 1000 - 100,
      now,
    });
    expect(step).toEqual({ action: 'hide', until: start + 8000 + 30_000 });
  });

  it('switches to the other source instead when it has real content at its edge', () => {
    const step = adStep({
      hiding: false,
      playing: playlist('ccccaa'),
      other: fresh('cccccccc'),
      adStart: start + 8000,
      playbackDate: start + 8000,
      now,
    });
    expect(step).toEqual({ action: 'switch' });
  });

  it('does not trust another source with ads, too little content or an old read', () => {
    expect(otherSourceIsClear(fresh('ccccca'), now)).toBe(false);
    expect(otherSourceIsClear(fresh('aaaccc'), now)).toBe(false);
    expect(otherSourceIsClear({ playlist: playlist('cccccccc'), readAt: now - 11_000 }, now)).toBe(false);
    expect(otherSourceIsClear(null, now)).toBe(false);
    expect(otherSourceIsClear(fresh('cccccccc'), now)).toBe(true);
  });

  it('keeps hiding while the break runs, and updates its end', () => {
    const step = adStep({
      hiding: true,
      playing: playlist('ccaaaa', 40),
      other: null,
      adStart: start + 4000,
      playbackDate: null,
      now,
    });
    expect(step).toEqual({ action: 'update', until: start + 4000 + 40_000 });
  });

  it('goes on once the live edge has 6 s of real content again (after the marked break)', () => {
    expect(
      adStep({ hiding: true, playing: playlist('aaaacc', 8), other: null, adStart: start, playbackDate: null, now }),
    ).toMatchObject({ action: 'update' });
    expect(
      adStep({ hiding: true, playing: playlist('aaaccc', 6), other: null, adStart: start, playbackDate: null, now }),
    ).toEqual({ action: 'resume' });
  });

  it('goes on from the other source while hiding, when that one is clear', () => {
    expect(
      adStep({
        hiding: true,
        playing: playlist('ccaaaa'),
        other: fresh('cccccccc'),
        adStart: start + 4000,
        playbackDate: null,
        now,
      }),
    ).toEqual({ action: 'resumeAndSwitch' });
  });

  it('does nothing without a playlist or without an ad', () => {
    expect(adStep({ hiding: false, playing: null, other: null, adStart: null, playbackDate: null, now })).toEqual({
      action: 'none',
    });
    expect(
      adStep({ hiding: false, playing: playlist('cccccc'), other: null, adStart: null, playbackDate: null, now }),
    ).toEqual({ action: 'none' });
  });
});

describe('when a break began', () => {
  /** What BreakStart says (in s) after each playlist, one read after the other; `from`: its first segment (index). */
  const after = (...reads: [pattern: string, from: number][]) => {
    const breakStart = new BreakStart();
    return reads.map(([pattern, from]) => {
      const read = playlist(pattern, null);
      for (const segment of read.segments) segment.programDate! += from * 2000;
      breakStart.read(read);
      return breakStart.date === null ? null : (breakStart.date - start) / 1000;
    });
  };

  it('stays known when the playlist no longer reaches back to it', () => {
    expect(after(['cccc', 0], ['ccaa', 2], ['aaaa', 4], ['aaaa', 9])).toEqual([null, 8, 8, 8]);
  });

  it('is where the content ended that was read last, when the playlist has moved on past it', () => {
    expect(after(['cccc', 0], ['aaaa', 7])).toEqual([null, 8]);
  });

  it('is the one of the newest break, also while content comes back at the edge', () => {
    expect(after(['caac', 0], ['accc', 2], ['ccca', 4])).toEqual([2, 2, 14]);
  });

  it('is the first segment of a stream that begins with a break, and unknown without dates', () => {
    expect(after(['aaaa', 0])).toEqual([0]);
    const breakStart = new BreakStart();
    const undated = playlist('ccaa', null);
    for (const segment of undated.segments) segment.programDate = null;
    breakStart.read(undated);
    expect(breakStart.date).toBe(null);
  });

  it('moves back when segments read as content turn out to be ads, with or without a new one', () => {
    expect(after(['cccc', 0], ['ccaa', 0], ['caaa', 1])).toEqual([null, 4, 4]);
    expect(after(['cccccc', 0], ['ccaaaa', 1])).toEqual([null, 6]);
    // Also after an earlier break, whose ads the playlist still has.
    expect(after(['aacccc', 0], ['aaccaa', 0], ['accaaa', 1])).toEqual([0, 8, 8]);
    // Its beginning has left the playlist.
    expect(after(['cccc', 0], ['ccaa', 0], ['aaaa', 3])).toEqual([null, 4, 4]);
  });

  it('may lie so far ahead that the break is over before the picture is there', () => {
    // From 8 to 38 s, and the picture is `behind` seconds behind the clock, which says 20 s.
    const over = (behind: number, adDuration: number | null = 30) =>
      endsBeforeReached(playlist('ccccaa', adDuration), start + 8000, start + 20_000 - behind * 1000, start + 20_000);
    expect(over(29)).toBe(false);
    expect(over(30)).toBe(true);
    // Twitch has not said when it ends.
    expect(over(13, null)).toBe(true);
  });
});

describe('clips while ads are skipped', () => {
  const clips = Array.from({ length: 14 }, (_, index) => ({ slug: `c${index}`, viewCount: 100 - index }));

  it('picks among the ten most viewed, none twice until all were seen', () => {
    const first = pickClipSlugs(clips, new Set(), () => 0.5);
    expect(first).toHaveLength(3);
    expect(first.every((slug) => Number(slug.slice(1)) < 10)).toBe(true);
    const played = new Set(clips.slice(0, 9).map((clip) => clip.slug));
    expect(pickClipSlugs(clips, played)).toEqual(['c9']);
    const all = new Set(clips.slice(0, 10).map((clip) => clip.slug));
    expect(pickClipSlugs(clips, all)).toHaveLength(3);
    expect(pickClipSlugs([], new Set())).toEqual([]);
  });

  it('reads the switch for the clips and the second-source report', () => {
    expect(normalizeSettings({}).blocker.adFillClips).toBe(true);
    expect(normalizeSettings({ blocker: { adFillClips: false } }).blocker.adFillClips).toBe(false);
    expect(parseBlockerEvent({ kind: 'switch', channel: 'Kanal' })).toEqual({ kind: 'switch', channel: 'Kanal' });
    expect(parseBlockerEvent({ kind: 'switch' })).toBeNull();
  });
});

describe('the ad-break switch', () => {
  const candidate = (id: string, pattern: string, options: { readAt?: number; adSeconds?: number } = {}) => ({
    id,
    watched: { playlist: playlist(pattern, options.adSeconds ?? 30), readAt: options.readAt ?? now - 1000 },
  });
  const base = {
    showing: null,
    candidates: [] as ReturnType<typeof candidate>[],
    noAlternative: false,
    otherSourceClear: false,
    hiding: false,
    adStart: start + 8000,
    playbackDate: null,
    now,
  };

  it('shows the first clear candidate once playback reaches the ad', () => {
    const candidates = [candidate('1', 'cccccccccccc'), candidate('2', 'cccccccccccc')];
    expect(switchStep({ ...base, primary: playlist('ccccaa'), candidates, playbackDate: start + 2000 })).toEqual({
      action: 'none',
    });
    expect(switchStep({ ...base, primary: playlist('ccccaa'), candidates, playbackDate: start + 7600 })).toEqual({
      action: 'show',
      candidate: '1',
      until: start + 8000 + 30_000,
    });
  });

  it('leaves it to the second source when that is clear, and says when no channel is clear', () => {
    const candidates = [candidate('1', 'ccccccccccca')];
    expect(switchStep({ ...base, primary: playlist('ccccaa'), candidates, otherSourceClear: true })).toEqual({
      action: 'none',
    });
    expect(switchStep({ ...base, primary: playlist('ccccaa'), candidates })).toEqual({
      action: 'noAlternative',
      until: start + 8000 + 30_000,
    });
    expect(switchStep({ ...base, primary: playlist('cccccccccccc'), noAlternative: true })).toEqual({ action: 'idle' });
  });

  it('a candidate needs 20 s without ads and a fresh read', () => {
    expect(candidateIsClear(candidate('1', 'cccccccccccc'), now)).toBe(true);
    // An ad 14 s back: not clear yet (a playlist without any ad counts as clear, as on macOS).
    expect(candidateIsClear(candidate('1', 'caccccccc', { adSeconds: 2 }), now)).toBe(false);
    expect(candidateIsClear(candidate('1', 'cccccccccccc', { readAt: now - 11_000 }), now)).toBe(false);
  });

  it('returns once the playing channel is ad-free for 20 s, goes on to the next when the shown one gets an ad', () => {
    const clear = candidate('1', 'cccccccccccc');
    expect(switchStep({ ...base, primary: playlist('aacccccccccccc', 4), showing: '1', candidates: [clear] })).toEqual({
      action: 'return',
    });
    expect(switchStep({ ...base, primary: playlist('ccaaaa'), showing: '1', candidates: [clear] })).toMatchObject({
      action: 'update',
    });
    const busy = candidate('1', 'cccccccccaaa');
    const next = candidate('2', 'cccccccccccc');
    expect(switchStep({ ...base, primary: playlist('ccaaaa'), showing: '1', candidates: [busy, next] })).toMatchObject({
      action: 'show',
      candidate: '2',
    });
    expect(switchStep({ ...base, primary: playlist('ccaaaa'), showing: '1', candidates: [busy] })).toEqual({
      action: 'return',
    });
    const silent = candidate('1', 'cccccccccccc', { readAt: now - 20_000 });
    expect(switchStep({ ...base, primary: playlist('ccaaaa'), showing: '1', candidates: [silent] })).toEqual({
      action: 'return',
    });
  });

  it('switches a hidden break too', () => {
    const candidates = [candidate('1', 'cccccccccccc')];
    expect(
      switchStep({ ...base, primary: playlist('ccaaaa'), candidates, hiding: true, playbackDate: start }),
    ).toMatchObject({ action: 'show', candidate: '1' });
  });
});

describe('watch time', () => {
  it('adds, ranks and picks the candidates', async () => {
    const { addWatchTime, adSwitchCandidates, watchRanking, watchTimeParts, normalizeLibrary } =
      await import('../src/shared/library');
    const sub = (id: string, name: string) => ({
      id,
      login: name,
      displayName: name,
      profileImageURL: null,
      addedAt: '',
    });
    const subscriptions = [sub('1', 'a'), sub('2', 'b'), sub('3', 'c'), sub('4', 'd')];
    let watched = addWatchTime({}, '2', 5);
    watched = addWatchTime(watched, '2', 5);
    watched = addWatchTime(watched, '3', 600);
    watched = addWatchTime(watched, 'x', 5);
    expect(watched).toEqual({ '2': 10, '3': 600 });
    expect(
      watchRanking(subscriptions, watched)
        .map((entry) => entry.subscription.id)
        .slice(0, 2),
    ).toEqual(['3', '2']);
    const live = (id: string, viewers: number) => ({
      ref: { id, login: id, displayName: id, profileImageURL: null },
      followers: null,
      stream: { id: `s${id}`, title: `Stream ${id}`, viewersCount: viewers, game: null } as never,
      lastLiveAt: null,
    });
    const statuses = { '1': live('1', 900), '2': live('2', 10), '3': live('3', 20), '4': live('4', 5000) };
    const candidates = adSwitchCandidates(subscriptions, statuses, watched, '3');
    expect(candidates.map((candidate) => candidate.ref.id)).toEqual(['2', '4', '1']);
    // Each with its stream's title, for the cinema badge while it shows.
    expect(candidates[0]).toEqual({ ref: statuses['2'].ref, title: 'Stream 2' });
    expect(watchTimeParts(59)).toEqual({ underAMinute: true });
    expect(watchTimeParts(3900)).toEqual({ hours: 1, minutes: 5 });
    expect(normalizeLibrary({ watchTime: { '5': 30, bad: 3, '6': -1 } }).watchTime).toEqual({ '5': 30 });
  });
});

describe('the cinema badge', () => {
  const a = { id: '1', login: 'a', displayName: 'A', profileImageURL: 'https://example.com/a.png' };
  const b = { id: '2', login: 'b', displayName: 'B', profileImageURL: null };

  it("names the chosen channel with the player's title", () => {
    expect(channelInPicture({ channel: a, title: 'A plays' }, null)).toEqual({ channel: a, title: 'A plays' });
    expect(channelInPicture(null, null)).toBeNull();
  });

  it('names the channel in the picture during the ad-break switch, with its own title', () => {
    // Unlike the macOS app, which keeps A's title under B's name.
    expect(channelInPicture({ channel: a, title: 'A plays' }, { channel: b, title: 'B plays' })).toEqual({
      channel: b,
      title: 'B plays',
    });
    // A stream without a title: its name, as the player's title falls back to it.
    expect(channelInPicture({ channel: a, title: 'A plays' }, { channel: b, title: '' })).toEqual({
      channel: b,
      title: 'B',
    });
  });

  it("follows the newest title of the channel in the picture, from the minute's candidates", () => {
    const c = { id: '3', login: 'c', displayName: 'C', profileImageURL: null };
    const showing = { ref: b, title: 'B plays' };
    // B renamed its stream: the badge takes the new title.
    expect(
      newerDetourTitle(showing, [
        { ref: c, title: 'C plays' },
        { ref: b, title: 'B talks' },
      ]),
    ).toBe('B talks');
    // Also when it drops its title (the badge then shows B's name).
    expect(newerDetourTitle(showing, [{ ref: b, title: '' }])).toBe('');
    // Unchanged, or B no longer among the candidates: the badge keeps what it has.
    expect(newerDetourTitle(showing, [{ ref: b, title: 'B plays' }])).toBeNull();
    expect(newerDetourTitle(showing, [{ ref: c, title: 'C plays' }])).toBeNull();
    expect(newerDetourTitle(showing, [])).toBeNull();
    // No switch: nothing to follow.
    expect(newerDetourTitle(null, [{ ref: b, title: 'B talks' }])).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { formatDuration, formatRelative, formatUptime } from '@shared/format';
import { applyPatch, defaultSettings, normalizeSettings } from '@shared/settings';
import { asksLowLatency, isPlaylistHost, usherUrl } from '@shared/usher';
import { navigate, initialNavigation, type NavigationState } from '../src/renderer/src/shell/router';
import { barPin, isKeyboardFocus } from '../src/renderer/src/player/barPin';
import { movesPictureFocus, pictureHolder } from '../src/renderer/src/player/pictureFocus';

const token = { value: '{"a":1}', signature: 'abc' };

describe('usher addresses', () => {
  it('builds the live address like the macOS app, with fast_bread', () => {
    const url = new URL(usherUrl({ kind: 'live', login: 'GronkhTV' }, token, () => 0.5));
    expect(url.origin + url.pathname).toBe('https://usher.ttvnw.net/api/channel/hls/gronkhtv.m3u8');
    expect(url.searchParams.get('token')).toBe('{"a":1}');
    expect(url.searchParams.get('sig')).toBe('abc');
    expect(url.searchParams.get('fast_bread')).toBe('true');
    expect(url.searchParams.get('allow_source')).toBe('true');
    expect(url.searchParams.get('p')).toBe('5500000');
  });

  it('builds the VOD address without the live-only parameters', () => {
    const url = new URL(usherUrl({ kind: 'vod', id: '123' }, token));
    expect(url.pathname).toBe('/vod/123.m3u8');
    expect(url.searchParams.has('fast_bread')).toBe(false);
    // Low latency off changes nothing for a video.
    expect(new URL(usherUrl({ kind: 'vod', id: '123' }, token, () => 0.5, false)).searchParams.has('fast_bread')).toBe(
      false,
    );
  });

  it('turns low latency off for a live session, as the macOS app does with fast_bread=false', () => {
    const live = { kind: 'live', login: 'gronkhtv' } as const;
    expect(new URL(usherUrl(live, token, () => 0.5, false)).searchParams.get('fast_bread')).toBe('false');
    expect(new URL(usherUrl(live, token, () => 0.5, true)).searchParams.get('fast_bread')).toBe('true');
  });

  it('asks for low latency unless the player turns it off for its own session', () => {
    // A flag left out is on (every session but the player's own); only false turns it off.
    expect(asksLowLatency('primary', undefined)).toBe(true);
    expect(asksLowLatency('primary', true)).toBe(true);
    expect(asksLowLatency('primary', false)).toBe(false);
    // The second source always asks for it, as on macOS.
    expect(asksLowLatency('backup', undefined)).toBe(true);
    expect(asksLowLatency('backup', true)).toBe(true);
    expect(asksLowLatency('backup', false)).toBe(true);
  });

  it('lets only Twitch playlist hosts through the main process', () => {
    expect(isPlaylistHost('https://usher.ttvnw.net/api/channel/hls/x.m3u8')).toBe(true);
    expect(isPlaylistHost('https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/x.m3u8')).toBe(true);
    expect(isPlaylistHost('https://d1m7jfoe9zdc1j.cloudfront.net/x/chunked/index-dvr.m3u8')).toBe(true);
    expect(isPlaylistHost('http://usher.ttvnw.net/x.m3u8')).toBe(false);
    expect(isPlaylistHost('https://ttvnw.net.evil.example/x.m3u8')).toBe(false);
    expect(isPlaylistHost('https://example.com/x.m3u8')).toBe(false);
  });
});

describe('player settings', () => {
  it('remembers volume and mute, within bounds', () => {
    expect(defaultSettings.player).toEqual({
      volume: 0.8,
      muted: false,
      showChat: true,
      thirdPartyEmotes: true,
      animatedEmotes: true,
      followRaids: true,
      hoverPreview: true,
      liveNotifications: false,
      adSwitch: true,
      quality: 'auto',
      lowLatency: true,
    });
    expect(normalizeSettings({ player: { volume: 7, muted: 'yes', showChat: false } }).player).toEqual({
      ...defaultSettings.player,
      volume: 1,
      showChat: false,
    });
    const quieter = applyPatch(defaultSettings, { player: { volume: 0.3 } });
    expect(quieter.player).toEqual({ ...defaultSettings.player, volume: 0.3 });
    expect(quieter.appearance).toEqual(defaultSettings.appearance);
  });

  it('keeps the preferred quality and low latency with the macOS raw values', () => {
    // Unknown values fall back to the default ("auto", on).
    expect(normalizeSettings({ player: { quality: 'bogus', lowLatency: 'no' } }).player).toEqual(
      defaultSettings.player,
    );
    expect(normalizeSettings({ player: { quality: 720, lowLatency: 0 } }).player).toEqual(defaultSettings.player);
    expect(normalizeSettings({ player: { quality: 'audio', lowLatency: false } }).player).toMatchObject({
      quality: 'audio',
      lowLatency: false,
    });
    for (const quality of ['auto', 'source', '1080', '720', '480', '360', '160', 'audio'])
      expect(normalizeSettings({ player: { quality } }).player.quality).toBe(quality);
    const lower = applyPatch(defaultSettings, { player: { quality: '480', lowLatency: false } });
    expect(lower.player).toEqual({ ...defaultSettings.player, quality: '480', lowLatency: false });
    // An invalid change keeps what was there.
    expect(applyPatch(lower, { player: { quality: '4k' } }).player.quality).toBe('480');
  });
});

describe('formatting', () => {
  it('shows uptime, duration and relative dates like the macOS app', () => {
    const now = new Date('2026-11-23T20:00:00Z');
    expect(formatUptime('2026-11-23T18:37:00Z', now)).toBe('1:23 h');
    expect(formatDuration(7384)).toBe('2:03:04');
    expect(formatDuration(184)).toBe('3:04');
    expect(formatRelative('2026-11-20T20:00:00Z', 'de', now)).toBe('vor 3 Tagen');
    expect(formatRelative('2026-11-20T20:00:00Z', 'en', now)).toBe('3 days ago');
    // In numbers, as the macOS app: "vor 1 Tag", not "gestern".
    expect(formatRelative(new Date(now.getTime() - 86_400_000), 'de', now)).toBe('vor 1 Tag');
  });
});

describe('players in the navigation', () => {
  const play = (login: string) => ({
    type: 'open' as const,
    route: { kind: 'play' as const, target: { kind: 'live' as const, login } },
  });

  it('replaces a player on top and keeps each player once in the stack', () => {
    let state: NavigationState = initialNavigation;
    state = navigate(state, play('a'));
    state = navigate(state, play('b'));
    expect(state.path).toHaveLength(1);
    state = navigate(state, { type: 'open', route: { kind: 'channel', login: 'b' } });
    state = navigate(state, play('A'));
    expect(state.path.map((route) => route.kind)).toEqual(['play', 'channel', 'play']);
    state = navigate(state, { type: 'open', route: { kind: 'channel', login: 'c' } });
    state = navigate(state, play('b'));
    // The same player further down leaves the stack.
    expect(state.path.filter((route) => route.kind === 'play')).toHaveLength(2);
    expect(state.path.at(-1)).toEqual({ kind: 'play', target: { kind: 'live', login: 'b' } });
  });
});

describe('keyboard focus in the picture', () => {
  const plays = { playing: true, skipping: false, clipShown: false, streamShown: true, streamFocused: false };

  it('is the stream while it plays, also while it is attached anew with the focus on it', () => {
    expect(pictureHolder(plays)).toBe('stream');
    // A switch, the shield or a quality attaches it anew: Chromium keeps the focus on it meanwhile.
    expect(pictureHolder({ ...plays, streamShown: false, streamFocused: true })).toBe('stream');
    // Attached anew after a hidden break, from a clip or the stage: the stage until it shows.
    expect(pictureHolder({ ...plays, streamShown: false })).toBe('stage');
  });

  it('goes to the clip while one plays during skipped ads, else to the stage', () => {
    // The stream is inert then; Chromium would leave the focus on it.
    expect(pictureHolder({ ...plays, skipping: true, streamFocused: true })).toBe('stage');
    expect(pictureHolder({ ...plays, skipping: true, clipShown: true })).toBe('clip');
    // The pre-roll wait: the stream is not on screen yet.
    expect(pictureHolder({ ...plays, playing: false, skipping: true, streamShown: false, clipShown: true })).toBe(
      'clip',
    );
    // The break is over and the clip still on screen for a moment: back to the stream.
    expect(pictureHolder({ ...plays, clipShown: true, streamFocused: false })).toBe('stream');
  });

  it('is the stage while the page loads, is offline or failed', () => {
    expect(pictureHolder({ ...plays, playing: false, streamShown: false })).toBe('stage');
    // A failure while the stream had the focus: it is hidden, the stage takes it.
    expect(pictureHolder({ ...plays, playing: false, streamShown: false, streamFocused: true })).toBe('stage');
  });

  it('moves only from inside the picture, and only when its holder changed', () => {
    expect(movesPictureFocus('stream', 'stage')).toBe(true);
    expect(movesPictureFocus('stage', 'clip')).toBe(true);
    expect(movesPictureFocus('clip', 'stream')).toBe(true);
    // An ad clip that ended took the focus with it: the next one, or the stage, gets it.
    expect(movesPictureFocus('gone', 'clip')).toBe(true);
    expect(movesPictureFocus('gone', 'stage')).toBe(true);
    expect(movesPictureFocus('stream', 'stream')).toBe(false);
    // The bar, a banner, the chat, the sidebar: the focus stays where the person put it.
    expect(movesPictureFocus('elsewhere', 'stage')).toBe(false);
    expect(movesPictureFocus('elsewhere', 'stream')).toBe(false);
  });
});

describe("the player bar's pin", () => {
  it("counts focus in the video's own controls as the keyboard's only while a key is handled", () => {
    expect(isKeyboardFocus({ focusVisible: true, ownControls: false, keyTurn: false })).toBe(true);
    // Tab into the video's own controls: the video does not match :focus-visible then.
    expect(isKeyboardFocus({ focusVisible: false, ownControls: true, keyTurn: true })).toBe(true);
    // A mouse click into them after an earlier key: the page sees only the focus (step 8's check).
    expect(isKeyboardFocus({ focusVisible: false, ownControls: true, keyTurn: false })).toBe(false);
    // A mouse click on the video or a button during a key turn is still no keyboard focus.
    expect(isKeyboardFocus({ focusVisible: false, ownControls: false, keyTurn: true })).toBe(false);
  });

  it('pins for keyboard focus anywhere and for Tab, not for other keys', () => {
    for (const inStage of [true, false]) {
      for (const blockerOpen of [true, false]) {
        expect(barPin({ kind: 'focus', keyboard: true, inStage, blockerOpen })).toBe('pin');
      }
    }
    expect(barPin({ kind: 'key', key: 'Tab' })).toBe('pin');
    expect(barPin({ kind: 'key', key: ' ' })).toBe('keep');
    expect(barPin({ kind: 'key', key: 'ArrowLeft' })).toBe('keep');
  });

  it('lets the bar hide again after a mouse press or mouse focus in the stage, also after a keyboard pin', () => {
    // Step 8's check: after a keyboard pin, a click in the picture left the bar on screen.
    expect(barPin({ kind: 'pointerDown', inStage: true, blockerOpen: false })).toBe('unpin');
    expect(barPin({ kind: 'focus', keyboard: false, inStage: true, blockerOpen: false })).toBe('unpin');
    // A mouse click into the video's own controls after an earlier key: mouse focus as well.
    const keyboard = isKeyboardFocus({ focusVisible: false, ownControls: true, keyTurn: false });
    expect(barPin({ kind: 'focus', keyboard, inStage: true, blockerOpen: false })).toBe('unpin');
  });

  it("keeps the pin for the mouse while the shield's popover is open, and inside it", () => {
    expect(barPin({ kind: 'pointerDown', inStage: true, blockerOpen: true })).toBe('keep');
    expect(barPin({ kind: 'focus', keyboard: false, inStage: true, blockerOpen: true })).toBe('keep');
    // The popover is a portal: its events pass through the stage, its elements lie outside it.
    expect(barPin({ kind: 'pointerDown', inStage: false, blockerOpen: false })).toBe('keep');
    expect(barPin({ kind: 'focus', keyboard: false, inStage: false, blockerOpen: false })).toBe('keep');
  });

  it('unpins when the focus leaves the stage, not for another element in it or for the popover', () => {
    expect(barPin({ kind: 'blur', toStage: false, blockerOpen: false })).toBe('unpin');
    expect(barPin({ kind: 'blur', toStage: true, blockerOpen: false })).toBe('keep');
    expect(barPin({ kind: 'blur', toStage: false, blockerOpen: true })).toBe('keep');
  });

  it("pins while the shield's popover is open, and keeps the pin when it closes onto keyboard focus", () => {
    expect(barPin({ kind: 'blocker', open: true, keyboardFocusInStage: false })).toBe('pin');
    // Closed with Escape, the keyboard focus is back on the shield (step 8's check: it hid 2.5 s
    // later).
    expect(barPin({ kind: 'blocker', open: false, keyboardFocusInStage: true })).toBe('keep');
    // Closed by a click elsewhere: the bar hides on its timer.
    expect(barPin({ kind: 'blocker', open: false, keyboardFocusInStage: false })).toBe('unpin');
  });
});

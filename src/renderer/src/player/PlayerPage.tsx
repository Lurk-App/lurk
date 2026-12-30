// The player: a dark stage over the info strip. Follows PlayerView of the macOS app (lurk-macos,
// Sources/Lurk/Views/PlayerView.swift): Lurk's bar at the top right appears with the mouse and hides
// after 2.5 s; the browser's own video controls take the place of AVKit's at the bottom.

import type { TFunction } from 'i18next';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeftRight,
  ChevronDown,
  Ellipsis,
  ListChecks,
  Maximize2,
  MessagesSquare,
  Minimize2,
  Megaphone,
  ShieldHalf,
  ShieldOff,
  TriangleExclamationPoint,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { channelInPicture, pickClipSlugs } from '@shared/adBreaks';
import { emptyTotals, type BlockerTotals } from '@shared/blocker';
import { refreshEvery } from '@shared/channelRefresh';
import type { MenuEntry, Platform } from '@shared/ipc';
import { twitchUrl } from '@shared/links';
import { formatDuration, formatNumber, formatRelative, formatUptime } from '@shared/format';
import { failureText, LoadError, readFailure, type LoadFailure } from '@shared/loadFailure';
import { audioOnlyLevel, qualityMaxHeight } from '@shared/quality';
import type { HistoryRecord } from '@shared/library';
import type { ChannelDetails, ChannelRef, GameRef, PlayTarget, VideoDetails } from '@shared/models';
import { Avatar, EmptyState, FloatingPanel, Icon, Spinner } from '../components';
import { Popover } from '../components/Popover';
import { Toast, useToast } from '../components/Toast';
import { SubscribeButton } from '../components/SubscribeButton';
import type { Route } from '../shell/router';
import { ChatPanel } from '../chat/ChatPanel';
import { useSettings } from '../useSettings';
import { barPin, isKeyboardFocus, type PinChange } from './barPin';
import { countWatchTime } from './countWatchTime';
import { PlayerEngine, type QualityLevel } from './engine';
import { movesPictureFocus, pictureHolder, type PictureFocus } from './pictureFocus';
import { useRaids, type PendingRaid } from './useRaids';
import './player.css';

type Phase = 'loading' | 'preroll' | 'playing' | 'offline' | 'failed';

/** Timing of the bar, as in the macOS app. */
const hideAfterMs = 2500;
const hideAfterLeaveMs = 800;
const fullScreenShortcut: Record<Platform, string> = { darwin: '⌃⌘F', win32: 'F11', linux: 'F11' };
const chatShortcut: Record<Platform, string> = { darwin: '⇧⌘K', win32: 'Ctrl+Shift+K', linux: 'Ctrl+Shift+K' };

export function PlayerPage({
  target,
  cinema,
  fullScreen,
  platform,
  open,
}: {
  target: PlayTarget;
  /** Fullscreen with the player on top: no sidebar, no info strip. */
  cinema: boolean;
  fullScreen: boolean;
  platform: Platform;
  open(route: Route): void;
}) {
  const { t, i18n } = useTranslation('player');
  const language = i18n.language;
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** The ad clip on the stage, while one is there. */
  const clipVideo = useRef<HTMLVideoElement | null>(null);
  const engine = useRef<PlayerEngine | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  /** Why the stream could not be loaded (what Twitch answered, or no answer); null for a playback failure. */
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [channel, setChannel] = useState<ChannelDetails | null>(null);
  const [vod, setVod] = useState<VideoDetails | null>(null);
  const [prerollEnd, setPrerollEnd] = useState<number | null>(null);
  const [levels, setLevels] = useState<QualityLevel[]>([]);
  const [chosenLevel, setChosenLevel] = useState(-1);
  const [shownLevel, setShownLevel] = useState<number | null>(null);
  /** What the ad blocker skipped in this stream (the shield's count and popover). */
  const [blocked, setBlocked] = useState({ breaks: 0, seconds: 0 });
  const [blockerOpen, setBlockerOpen] = useState(false);
  /** A mid-roll is hidden now; its expected end (ms) when known. */
  const [adHide, setAdHide] = useState<{ until: number | null } | null>(null);
  const toast = useToast();
  /** Who the blocker's log names; known once the channel or video loaded. */
  const channelName = useRef('');
  const controls = useBarVisibility();
  const settings = useSettings();
  // Popular clips of the channel while ads are skipped (Werbeblocker → "Clips des Kanals zeigen").
  const clipsWanted =
    target.kind === 'live' &&
    (settings?.blocker.enabled ?? true) &&
    (settings?.blocker.adFillClips ?? true) &&
    (phase === 'preroll' || (phase === 'playing' && adHide !== null));
  // In the preferred quality's height, else up to 1080p (the macOS app's ClipPlayback.pick).
  const clipHeight = qualityMaxHeight(settings?.player.quality ?? 'auto') ?? 1080;
  const adClip = useAdClip(channel?.ref.login ?? null, clipsWanted, clipHeight);
  const [playingClip, setPlayingClip] = useState<string | null>(null);
  // A new break starts without a clip on screen.
  useEffect(() => {
    if (!clipsWanted) setPlayingClip(null);
  }, [clipsWanted]);
  /** A switch or reload attaches the stream anew: the project's spinner until it plays, or stands paused. */
  const [reattaching, setReattaching] = useState(false);
  /** The ad-break switch shows another subscribed channel (with its title); the break's expected end. */
  const [detour, setDetour] = useState<{ channel: ChannelRef; title: string; until: number | null } | null>(null);
  /** A break without a clear subscribed channel (shown while ads play as they are). */
  const [noAlternative, setNoAlternative] = useState<{ until: number | null } | null>(null);
  const showChat = settings?.player.showChat ?? true;
  // As the macOS app (startLiveTools → startRaidWatch): raids are watched from the moment the live
  // stream plays until the player leaves the channel (the page is mounted per target). "Erneut
  // versuchen" keeps the watcher, and the minute's refresh never ends it, whatever it says about the
  // stream: a raid ends the stream, and its start must still arrive. Not beside an offline channel.
  const [raidChannel, setRaidChannel] = useState<string | null>(null);
  const raids = useRaids(raidChannel, settings?.player.followRaids ?? true, (raidTarget) =>
    // Like twitch.tv: the player switches to the raided channel.
    open({ kind: 'play', target: { kind: 'live', login: raidTarget.login } }),
  );
  // "live seit" moves on.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const targetKey = target.kind === 'live' ? `live:${target.login.toLowerCase()}` : `vod:${target.id}`;
  /**
   * What the next player of the same target – "Erneut versuchen", or a new start after a stream's end –
   * takes over: that the filter failed (the macOS app's blockerFailed; the shield's switch keeps it as
   * well), and where the viewer was in a video that failed, perhaps after a jump to a place that never
   * came. The library knows only what played. The new start also takes over that the viewer had paused:
   * "Erneut versuchen" plays.
   */
  const carried = useRef<{ key: string; unfiltered: boolean; place: number | null; paused: boolean }>({
    key: targetKey,
    unfiltered: false,
    place: null,
    paused: false,
  });
  /** When the broadcast began after whose end the page started the player anew by itself. */
  const renewedAfter = useRef<string | null | undefined>(undefined);

  // Load the channel or video, then start a session. Only the page on top is mounted, so leaving
  // or covering the player stops it and frees hls.js.
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let cancelled = false;
    if (carried.current.key !== targetKey) {
      carried.current = { key: targetKey, unfiltered: false, place: null, paused: false };
    }
    const { paused } = carried.current;
    carried.current.paused = false;
    // Ends the channel refresh with the session (a new target, "Erneut versuchen", leaving).
    const refresh = new AbortController();
    setPhase('loading');
    setFailure(null);
    setLevels([]);
    setChosenLevel(-1);
    setShownLevel(null);
    setBlocked({ breaks: 0, seconds: 0 });
    setAdHide(null);
    setReattaching(false);
    setDetour(null);
    setNoAlternative(null);
    toast.clear();
    channelName.current = '';
    let skipping = false;
    // What the history keeps once playback runs ("Wiedergabeverlauf speichern" decides in main).
    let historyRecord: HistoryRecord | null = null;
    /** When the broadcast that plays began. */
    let broadcast: string | null = null;
    const session = new PlayerEngine(element, {
      onPreroll: (end) => {
        if (cancelled) return;
        setPrerollEnd(end);
        setPhase('preroll');
        // A break counts when it begins, its time when it ends (as on macOS).
        if (!skipping) {
          skipping = true;
          window.lurk.blocker.record({ kind: 'skipStart' });
          setBlocked((value) => ({ ...value, breaks: value.breaks + 1 }));
        }
      },
      onPrerollDone: (seconds) => {
        if (cancelled) return;
        window.lurk.blocker.record({ kind: 'skipEnd', channel: channelName.current || 'Stream', seconds });
        setBlocked((value) => ({ ...value, seconds: value.seconds + seconds }));
      },
      onPrune: (report, onScreen) => {
        if (cancelled) return;
        window.lurk.blocker.record({
          kind: 'prune',
          // The channel whose playlist it was: during the ad-break switch the one on screen (as on macOS).
          channel: onScreen?.displayName ?? (channelName.current || 'Stream'),
          segments: report.removedSegments,
          seconds: report.removedSeconds,
          rule: [...report.rules].sort()[0] ?? 'm3u-prune',
        });
      },
      onReattach: () => !cancelled && setReattaching(true),
      onDetour: (switched, until) => !cancelled && setDetour({ channel: switched.ref, title: switched.title, until }),
      onDetourUpdate: (until, title) =>
        !cancelled && setDetour((value) => (value ? { ...value, title, until } : value)),
      onDetourEnd: () => !cancelled && setDetour(null),
      onNoAlternative: (active, until) => !cancelled && setNoAlternative(active ? { until } : null),
      onPlaying: () => {
        if (cancelled) return;
        setReattaching(false);
        setPhase('playing');
        if (historyRecord) {
          window.lurk.library.record(historyRecord);
          historyRecord = null;
        }
      },
      // Nothing is left to wait for; the history takes the stream or video once it plays.
      onStill: () => {
        if (cancelled) return;
        setReattaching(false);
        setPhase('playing');
      },
      onLevels: (list) => !cancelled && setLevels(list),
      onLevel: (index) => !cancelled && setShownLevel(index),
      onChosenLevel: (index) => !cancelled && setChosenLevel(index),
      // A mid-roll: hidden from the moment playback reaches it; counted like a pre-roll.
      onAdHide: (until) => {
        if (cancelled) return;
        setAdHide({ until });
        window.lurk.blocker.record({ kind: 'skipStart' });
        setBlocked((value) => ({ ...value, breaks: value.breaks + 1 }));
      },
      onAdUpdate: (until) => !cancelled && setAdHide({ until }),
      onAdResume: (seconds) => {
        if (cancelled) return;
        setAdHide(null);
        window.lurk.blocker.record({ kind: 'skipEnd', channel: channelName.current || 'Stream', seconds });
        setBlocked((value) => ({ ...value, seconds: value.seconds + seconds }));
      },
      onAdCancel: () => !cancelled && setAdHide(null),
      // The second source took over: a break that never showed.
      onSourceSwitch: () => {
        if (cancelled) return;
        window.lurk.blocker.record({ kind: 'switch', channel: channelName.current || 'Stream' });
        setBlocked((value) => ({ ...value, breaks: value.breaks + 1 }));
        toast.show({ text: t('sourceSwitched') });
      },
      // A playback failure names no cause (D9), whichever the engine reports – hls.js's error name, a
      // stalled or unreadable playlist, the filter's error: nothing a person can act on, and the
      // title says it.
      onFatal: (_cause, place) => {
        if (cancelled) return;
        carried.current.place = place;
        setFailure(null);
        setPhase('failed');
      },
      // The channel may be live again since. A new start asks Twitch: it plays the new broadcast or ends in
      // the offline panel. Only once for each broadcast, as Twitch may still call one live that is over.
      onOver: (paused) => {
        if (cancelled) return;
        if (renewedAfter.current === broadcast) {
          setFailure(null);
          setPhase('failed');
          return;
        }
        renewedAfter.current = broadcast;
        carried.current.paused = paused;
        setAttempt((value) => value + 1);
      },
      // As the macOS app: once per player and channel, as a warning; the stream restarts unfiltered.
      onFilterFailed: () => {
        if (cancelled) return;
        carried.current.unfiltered = true;
        toast.show({ text: t('blockerFailed'), error: true });
      },
    });
    engine.current = session;
    void (async () => {
      try {
        if (target.kind === 'live') {
          const details = await window.lurk.twitch.channel(target.login);
          if (cancelled) return;
          setChannel(details);
          if (!details) throw new LoadError({ kind: 'notFound' });
          channelName.current = details.ref.displayName;
          if (!details.stream) {
            setPhase('offline');
            return;
          }
          broadcast = details.stream.startedAt;
          historyRecord = {
            target: { kind: 'live', login: details.ref.login },
            channelLogin: details.ref.login,
            channelName: details.ref.displayName,
            title: details.stream.title,
            gameName: details.stream.game?.displayName ?? null,
            thumbnailURL: details.ref.profileImageURL,
            duration: null,
          };
          const { unfiltered } = carried.current;
          await session.start(target, { channelId: details.ref.id, unfiltered, paused });
          if (cancelled) return;
          setRaidChannel(details.ref.id);
          // As the macOS app: once the stream plays, the channel is asked again every minute –
          // title, category, viewers and uptime follow without a new session; a failed question
          // changes nothing. An answer without a stream leaves the chat and the bar as they are.
          void refreshEvery({
            load: () => window.lurk.twitch.channel(target.login),
            apply: (fresh) => {
              setChannel(fresh);
              channelName.current = fresh.ref.displayName;
            },
            signal: refresh.signal,
          });
        } else {
          const details = await window.lurk.twitch.video(target.id);
          if (cancelled) return;
          setVod(details);
          if (!details) throw new LoadError({ kind: 'notFound' });
          channelName.current = details.owner?.displayName ?? '';
          historyRecord = {
            target,
            channelLogin: details.owner?.login ?? '',
            channelName: details.owner?.displayName ?? '',
            title: details.title,
            gameName: details.game?.displayName ?? null,
            thumbnailURL: details.thumbnailURL,
            duration: details.lengthSeconds || null,
          };
          // A video starts where it was left ("Position in Videos merken"), after a failure where it failed.
          const resume = await window.lurk.library.resumePosition(target.id, details.lengthSeconds || null);
          if (cancelled) return;
          await session.start(target, { startPosition: carried.current.place ?? resume });
        }
      } catch (error) {
        if (cancelled) return;
        // What Twitch answered, as the macOS app maps it: a live channel's playlist gone (it ended
        // since the channel was asked) is the offline panel; the rest names its cause. An error that
        // carries no answer (no connection, a timeout) says so, as the lists do.
        const reason: LoadFailure = readFailure(error) ?? { kind: 'unanswered' };
        if (reason.kind === 'offline') {
          setPhase('offline');
          return;
        }
        setFailure(reason);
        setPhase('failed');
      }
    })();
    return () => {
      cancelled = true;
      refresh.abort();
      session.destroy();
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new session only for a new target or a retry
  }, [targetKey, attempt]);

  // Picture-in-picture is the video's own (Chromium's button, as AVKit's on macOS). Everything Lurk
  // changes in the player keeps it – every new attach and "Erneut versuchen" play in the same
  // element, and Chromium keeps the window (measured on macOS) –, and it ends when the player is
  // left or the channel changes (the page is mounted per target). Chromium would keep the window
  // open on the removed element, with its last picture (measured on macOS).
  useEffect(() => {
    const element = video.current;
    return () => {
      if (element && document.pictureInPictureElement === element) {
        void document.exitPictureInPicture().catch(() => undefined);
      }
    };
  }, []);

  // The ad-break switch follows its setting at once ("…" menu or the settings tab).
  const adSwitch = settings?.player.adSwitch ?? true;
  useEffect(() => {
    engine.current?.setAdSwitch(adSwitch);
  }, [adSwitch]);

  // Watch time for the switch's ranking: the channel on screen counts (during the switch the shown
  // one), never a clip or a hidden break.
  const watchedId = useRef<string | null>(null);
  watchedId.current =
    phase === 'playing' && !adHide && !reattaching
      ? (detour?.channel.id ?? (target.kind === 'live' ? channel?.ref.id : vod?.owner?.id) ?? null)
      : null;
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    return countWatchTime(element, () => watchedId.current, window.lurk.library.addWatchTime);
  }, []);

  // A video's position: every 10 s while the page shows it, and once more on leaving, as the macOS
  // app keeps it. The main process ignores it while "Position in Videos merken" is off. The last
  // played time is kept as it goes: on leaving, the session has already emptied the element.
  const vodLength = vod?.lengthSeconds ?? null;
  useEffect(() => {
    const element = video.current;
    if (target.kind !== 'vod' || !element) return;
    const id = target.id;
    let played = 0;
    const onTime = () => {
      if (element.currentTime > 0) played = element.currentTime;
    };
    const save = () => {
      if (played > 0) window.lurk.library.saveProgress(id, played, vodLength || null);
    };
    element.addEventListener('timeupdate', onTime);
    const timer = window.setInterval(save, 10_000);
    return () => {
      element.removeEventListener('timeupdate', onTime);
      window.clearInterval(timer);
      save();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one per video and its length
  }, [targetKey, vodLength]);

  // Volume and mute are remembered (the macOS app keeps the volume too).
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let timer: number | undefined;
    void window.lurk.settings.get().then(({ player }) => {
      element.volume = player.volume;
      element.muted = player.muted;
    });
    const save = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void window.lurk.settings.update({ player: { volume: element.volume, muted: element.muted } });
      }, 400);
    };
    element.addEventListener('volumechange', save);
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener('volumechange', save);
    };
  }, []);

  const ref = target.kind === 'live' ? (channel?.ref ?? null) : (vod?.owner ?? null);
  // Like the macOS app's displayTitle: the stream's title, else the channel; a VOD's, else "Video".
  const title =
    target.kind === 'live'
      ? channel?.stream?.title || channel?.ref.displayName || target.login
      : vod?.title || t('video');
  // The window title as in the macOS player: the channel, for a VOD "<Owner> – <Titel>".
  const windowTitle =
    target.kind === 'live'
      ? (channel?.ref.displayName ?? target.login)
      : vod
        ? t('vodTitle', { owner: vod.owner?.displayName ?? t('video'), title: vod.title })
        : t('video');
  useEffect(() => {
    document.title = windowTitle;
    return () => {
      document.title = 'Lurk';
    };
  }, [windowTitle]);

  // Escape leaves fullscreen (a desktop addition: the macOS app has no Escape of its own). An open
  // popover takes it first (it stops the key).
  useEffect(() => {
    if (!fullScreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') window.lurk.setFullScreen(false);
    };
    window.addEventListener('keydown', onKey);
    // The video's own controls keep their keys from the page (measured on macOS, Electron 45): there
    // the main process passes Escape on.
    const stop = window.lurk.onCommand((command) => {
      if (command === 'escape' && inOwnControls(document.activeElement)) window.lurk.setFullScreen(false);
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      stop();
    };
  }, [fullScreen]);

  // Tab in the video's own controls never reaches the page either: the main process passes every
  // plain Tab of the window on (not Shift+Tab, which leads away from the bar), and only one while
  // the focus is in those controls counts here. It keeps the bar open – at once, not at React's
  // next render –, so a later Tab out of them reaches it. (The page gets it after Chromium may
  // already have moved the focus: from the controls' last one, with the bar hidden, that first Tab
  // can still pass the bar.)
  const { pin: pinBar, reveal: revealBar } = controls;
  useEffect(
    () =>
      window.lurk.onCommand((command) => {
        const active = document.activeElement;
        if (command === 'tab' && inOwnControls(active) && stage.current?.contains(active)) flushSync(pinBar);
      }),
    [pinBar],
  );

  /**
   * A key is being handled: focus that moves now came by keyboard. Set by every key that reaches the
   * page, until the end of its turn – a mouse click in the video's own controls reaches the page only
   * as the focus it moves (measured on macOS, Electron 45), so "the last input" would still be an
   * earlier key.
   */
  const keyTurn = useRef(false);
  /**
   * What last took the focus, when it holds the picture (the stream, an ad clip or the stage); a
   * pointer press clears it.
   */
  const pictureFocus = useRef<Element | null>(null);
  /** Lurk moves the focus itself: the picture changed under it. */
  const focusMoving = useRef(false);
  useEffect(() => {
    let turnEnd: number | undefined;
    const onKey = (event: KeyboardEvent) => {
      keyTurn.current = true;
      window.clearTimeout(turnEnd);
      // A task of its own runs after the key's own (Tab moves the focus there).
      turnEnd = window.setTimeout(() => {
        keyTurn.current = false;
      }, 0);
      // Chromium takes the focus out of the video's own controls when it hides them, 3 s after the
      // mouse stops (measured on macOS, Electron 45, after a mouse click into them): the page's body
      // has it then, and Tab goes on from the video. The bar shows for that Tab, at once, so the Tab
      // reaches it.
      if (event.key === 'Tab' && document.activeElement === document.body && pictureFocus.current?.isConnected) {
        flushSync(revealBar);
      }
    };
    const onPointer = () => {
      pictureFocus.current = null;
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      pictureFocus.current =
        target instanceof Element && holdsPicture(target, stage.current, video.current) ? target : null;
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.clearTimeout(turnEnd);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('focusin', onFocusIn, true);
    };
  }, [revealBar]);

  const link = target.kind === 'live' ? twitchUrl({ kind: 'channel', login: target.login }) : twitchUrl(target);
  // As the macOS app (PlayerModel.isLive): the chat, its button, the switch's "…" entry and the
  // cinema badge's ring follow the target – also while loading, offline or failed, and when a
  // refresh says the stream ended. Only the info strip's ring follows the stream.
  const liveTarget = target.kind === 'live';
  const live = liveTarget && Boolean(channel?.stream);
  // The cinema badge: the channel in the picture (during the ad-break switch the one shown).
  const badge = channelInPicture(ref ? { channel: ref, title } : null, detour);
  // As the macOS app (PlayerView.chatNote): during the ad-break switch the chat stays A's and says so.
  const chatNote =
    detour && ref ? t('chat:detourNote', { primary: ref.displayName, channel: detour.channel.displayName }) : null;

  async function showQualityMenu(event: MouseEvent<HTMLButtonElement>) {
    // As the macOS app's picker: "Automatisch", the stream's variants as its master lists them, "Nur
    // Audio" last.
    const entries: MenuEntry[] = [
      { type: 'item', id: '-1', label: t('auto'), checked: chosenLevel === -1 },
      ...levels.map((level): MenuEntry => ({
        type: 'item',
        id: String(level.index),
        label: levelLabel(level, t),
        checked: chosenLevel === level.index,
      })),
    ];
    const chosen = await controls.withMenu(() => window.lurk.showMenu(entries, below(event.currentTarget)));
    if (chosen === null) return;
    const index = Number(chosen);
    setChosenLevel(index);
    engine.current?.setLevel(index);
  }

  async function showMoreMenu(event: MouseEvent<HTMLButtonElement>) {
    const chosen = await controls.withMenu(() =>
      window.lurk.showMenu(
        [
          { type: 'item', id: 'copy', label: t('copyLink') },
          { type: 'item', id: 'open', label: t('openOnTwitch') },
          ...(liveTarget
            ? [{ type: 'item' as const, id: 'adSwitch', label: t('adSwitchMenu'), checked: adSwitch }]
            : []),
        ],
        below(event.currentTarget),
      ),
    );
    if (chosen === 'copy') window.lurk.copyLink(link);
    if (chosen === 'open') window.lurk.openExternal(link);
    if (chosen === 'adSwitch') void window.lurk.settings.update({ player: { adSwitch: !adSwitch } });
  }

  const shown = levels.find((level) => level.index === (chosenLevel === -1 ? shownLevel : chosenLevel));
  const qualityLabel =
    chosenLevel === audioOnlyLevel
      ? t('audioOnly')
      : chosenLevel === -1
        ? shown
          ? t('autoWith', { level: levelLabel(shown, t) })
          : t('auto')
        : shown
          ? levelLabel(shown, t)
          : t('auto');
  const shortcut = fullScreenShortcut[platform];
  const failureLine = failure ? failureText(failure) : null;
  /** Ads are being skipped: the pre-roll wait or a hidden mid-roll. */
  const skipping = phase === 'preroll' || (phase === 'playing' && adHide !== null);
  // Once a clip played in this break, the next one takes its place without the preview in between.
  const clipShown = adClip.clip !== null && playingClip !== null;
  // For screen readers: the channel in the picture (during the ad-break switch the other one); a
  // video is "Video", as everywhere else on the page.
  const pictureName = target.kind === 'live' ? (badge?.channel.displayName ?? target.login) : null;

  // Keyboard focus in the picture follows it (D17): when a hidden break begins, to the clip while one
  // plays, else to the stage (Chromium leaves it on the `inert` stream); back to the stream after the
  // break; to the next clip when one ends; to the stage when the stream fails. Never from the bar, a
  // banner or the rest of the window, and nothing when the picture never had it.
  const playing = phase === 'playing';
  const streamShown = playing && !reattaching;
  const clipSlug = clipShown ? (adClip.clip?.slug ?? null) : null;
  useLayoutEffect(() => {
    const stream = video.current;
    const stageElement = stage.current;
    if (!stream || !stageElement) return;
    const active = document.activeElement;
    const holder = pictureHolder({ playing, skipping, clipShown, streamShown, streamFocused: active === stream });
    const focus: PictureFocus =
      active === stream
        ? 'stream'
        : active === stageElement
          ? 'stage'
          : holdsPicture(active, stageElement, stream)
            ? 'clip'
            : // An ad clip removed while it had the focus left it on the body.
              (!active || active === document.body) && pictureFocus.current?.isConnected === false
              ? 'gone'
              : 'elsewhere';
    if (!movesPictureFocus(focus, holder)) return;
    const element = holder === 'stream' ? stream : holder === 'clip' ? clipVideo.current : stageElement;
    if (!element) return;
    focusMoving.current = true;
    element.focus({ preventScroll: true });
    focusMoving.current = false;
  }, [playing, skipping, clipShown, streamShown, clipSlug]);

  return (
    <div className="player-layout">
      <div className={`player-page${cinema ? ' is-cinema' : ''}`}>
        <div
          ref={stage}
          className="stage dark-scope"
          // It holds the focus while the picture has nothing to take it (see above).
          tabIndex={-1}
          onMouseMove={controls.reveal}
          onMouseLeave={controls.leave}
          // Keyboard users: a key in the stage shows the bar, as the mouse does; Tab keeps it open, so
          // the next Tab reaches it also from the video's own controls, where no key reaches the page.
          onKeyDown={(event) => {
            controls.reveal();
            controls.follow(barPin({ kind: 'key', key: event.key }));
          }}
          // A mouse press in the picture lets it hide again, as for the mouse (not in the shield's
          // popover, which keeps it open).
          onPointerDown={(event) => {
            const inStage = event.currentTarget.contains(event.target as Node);
            controls.follow(barPin({ kind: 'pointerDown', inStage, blockerOpen }));
          }}
          onFocus={(event) => {
            // Focus entering the stage shows the bar – not when the picture changed under it.
            if (!focusMoving.current) controls.reveal();
            // Keyboard focus anywhere in the stage keeps it open, as the video's own controls stay
            // while they have it: their keys never reach the page (measured on macOS, Electron 45), so
            // this is what lets Tab reach the bar from them. Mouse focus lets it hide again – also a
            // click in the video's own controls, of which the page sees only the focus.
            const keyboard = keyboardFocus(event.target, keyTurn.current);
            const inStage = event.currentTarget.contains(event.target);
            controls.follow(barPin({ kind: 'focus', keyboard, inStage, blockerOpen }));
          }}
          onBlur={(event) => {
            // Focus moving into the shield's popover keeps the bar open.
            const toStage = event.currentTarget.contains(event.relatedTarget);
            controls.follow(barPin({ kind: 'blur', toStage, blockerOpen }));
          }}
          aria-label={t('player')}
          role="region"
        >
          <video
            ref={video}
            className={`stage-video${streamShown ? ' is-visible' : ''}`}
            aria-label={pictureName ? t('streamLabel', { name: pictureName }) : t('video')}
            // While ads are skipped the clip or the dimmed preview covers it: out of the Tab order and
            // the accessibility tree, so its controls cannot start the hidden stream.
            inert={skipping}
            controls
            controlsList="nodownload nofullscreen noremoteplayback"
            playsInline
          />

          {phase === 'loading' ? (
            <div className="stage-center message-area">
              <Spinner size="large" label={t('loading')} />
            </div>
          ) : null}

          {reattaching && phase === 'playing' && !skipping ? (
            <div className="stage-center message-area">
              <Spinner size="large" label={t('loading')} />
            </div>
          ) : null}
          {skipping && !clipShown ? <AdWaitBackdrop url={channel?.stream?.previewImageURL ?? null} /> : null}
          {adClip.clip ? (
            <video
              key={adClip.clip.slug}
              // The stage's video look; above the stream, which is not shown meanwhile.
              className={`stage-video stage-clip${clipShown ? ' is-visible' : ''}`}
              src={adClip.clip.url}
              aria-label={t('clipLabel')}
              autoPlay
              playsInline
              // The player's own controls, as the macOS app plays the clip in the stream's player:
              // volume and mute stay at hand during the break, and they are the stream's.
              controls
              controlsList="nodownload nofullscreen noremoteplayback"
              // Picture-in-picture is the stream's alone: its window keeps the stream's paused
              // picture during the break (unlike macOS, whose one player shows the clip there).
              disablePictureInPicture
              ref={(element) => {
                clipVideo.current = element;
                if (element && video.current) {
                  element.volume = video.current.volume;
                  element.muted = video.current.muted;
                }
              }}
              onVolumeChange={(event) => {
                const stream = video.current;
                if (!stream) return;
                stream.volume = event.currentTarget.volume;
                stream.muted = event.currentTarget.muted;
              }}
              onPlaying={() => setPlayingClip(adClip.clip?.slug ?? null)}
              onEnded={adClip.next}
              onError={adClip.drop}
            />
          ) : null}

          {phase === 'offline' && channel ? (
            <OfflinePanel
              channel={channel}
              onPast={() => open({ kind: 'channel', login: channel.ref.login, displayName: channel.ref.displayName })}
            />
          ) : null}

          {phase === 'failed' ? (
            <div className="stage-center message-area">
              <EmptyState
                icon={TriangleExclamationPoint}
                title={t('failedTitle')}
                // The cause Twitch answered, as the macOS app words it, or that it did not answer;
                // none for a playback failure.
                text={failureLine ? t(failureLine.key, failureLine.values ?? {}) : undefined}
                action={{
                  label: t('retry'),
                  onClick: () => {
                    // The button goes with the failure: the stage keeps the focus, then the stream.
                    stage.current?.focus({ preventScroll: true });
                    setAttempt((value) => value + 1);
                  },
                }}
              />
            </div>
          ) : null}

          {phase === 'playing' ? (
            <div className={`control-bar fade-toggle${controls.visible ? ' is-visible' : ''}`}>
              {levels.length > 0 ? (
                <>
                  <button
                    type="button"
                    className="bar-text-button"
                    title={t('quality')}
                    aria-haspopup="menu"
                    onClick={showQualityMenu}
                  >
                    <span>{qualityLabel}</span>
                    <Icon icon={ChevronDown} size={11} />
                  </button>
                  <BarDivider />
                </>
              ) : null}
              {liveTarget ? (
                <BarIcon
                  icon={MessagesSquare}
                  on={showChat}
                  help={
                    showChat
                      ? t('chat:hide', { shortcut: chatShortcut[platform] })
                      : t('chat:show', { shortcut: chatShortcut[platform] })
                  }
                  onClick={() => void window.lurk.settings.update({ player: { showChat: !showChat } })}
                />
              ) : null}
              <BlockerButton
                enabled={settings?.blocker.enabled ?? true}
                stream={blocked}
                onOpenChange={(open) => {
                  setBlockerOpen(open);
                  // Closed with Escape, the focus is back on the shield: keyboard focus keeps it open.
                  const keyboardFocusInStage = keyboardFocusIn(stage.current);
                  controls.follow(barPin({ kind: 'blocker', open, keyboardFocusInStage }));
                }}
                onToggle={(enabled) => {
                  // Takes effect at once: what is on screen plays again from its session, with or
                  // without the filter – bar, popover and quality stay, and so does the channel the
                  // ad-break switch shows, with the chat's note (as the macOS app's setAdBlock).
                  void window.lurk.settings.update({ blocker: { enabled } }).then(() => engine.current?.reload());
                }}
              />
              <BarIcon icon={Ellipsis} size={14} help={t('more')} menu onClick={showMoreMenu} />
              <BarIcon
                icon={fullScreen ? Minimize2 : Maximize2}
                help={fullScreen ? t('exitFullscreen', { shortcut }) : t('fullscreen', { shortcut })}
                onClick={() => window.lurk.setFullScreen(!fullScreen)}
              />
            </div>
          ) : null}

          {cinema && controls.visible && badge ? (
            <div className="status-badges">
              <div className="channel-badge">
                {/* A new picture for each channel: one that failed to load stays the other's otherwise. */}
                <Avatar key={badge.channel.id} url={badge.channel.profileImageURL} size={34} live={liveTarget} />
                <span className="channel-badge-text">
                  <span className="channel-badge-name">{badge.channel.displayName}</span>
                  <span className="channel-badge-title">{badge.title}</span>
                </span>
              </div>
            </div>
          ) : null}

          <div className="banners">
            {skipping ? (
              <AdSkipBanner
                kind={phase === 'preroll' ? 'preroll' : 'midroll'}
                end={phase === 'preroll' ? prerollEnd : (adHide?.until ?? null)}
                clipTitle={clipShown ? (adClip.clip?.title ?? '') : null}
              />
            ) : null}
            {raids.pending && ref ? (
              <RaidBanner source={ref.displayName} raid={raids.pending} stay={raids.stay} goNow={raids.goNow} />
            ) : null}
            {detour && ref ? (
              <AdBreakBanner
                primary={ref.displayName}
                channel={detour.channel.displayName}
                until={detour.until}
                onBack={() => engine.current?.goBack()}
                onStay={() => {
                  const adopted = engine.current?.adoptDetour();
                  if (adopted) open({ kind: 'play', target: { kind: 'live', login: adopted.login } });
                }}
              />
            ) : noAlternative && !skipping && ref ? (
              <AdBreakBanner primary={ref.displayName} channel={null} until={noAlternative.until} />
            ) : null}
          </div>
          {/* The live region is always there and gets its text later, so every screen reader
            announces it – once: the visible countdown is not read out every second. */}
          <span className="visually-hidden" role="status">
            {phase === 'preroll'
              ? `${t('prerollTitle')}. ${t('prerollDetail')}`
              : adHide
                ? `${t('midrollTitle')}. ${t('midrollDetail')}`
                : detour && ref
                  ? t('detourTitle', { primary: ref.displayName, channel: detour.channel.displayName })
                  : noAlternative && ref
                    ? `${t('breakTitle', { primary: ref.displayName })}. ${t('noAlternative')}`
                    : raids.pending && ref
                      ? `${t('chat:raidTitle', { source: ref.displayName, target: raids.pending.target.displayName })}. ${t('chat:raidDetailNoViewers')}`
                      : ''}
          </span>
          <Toast toast={toast.toast} className="stage-toast" />
        </div>

        {cinema ? null : (
          <InfoStrip
            title={title}
            channel={ref}
            live={live}
            game={target.kind === 'live' ? (channel?.stream?.game ?? null) : (vod?.game ?? null)}
            details={target.kind === 'live' ? liveDetails(channel, t, language) : vodDetails(vod, t, language)}
            open={open}
          />
        )}
      </div>
      {/* As the macOS app: for every live target while "Chat" is on – while loading, beside an
        offline channel, on failure, also in fullscreen; never beside a video. */}
      {showChat && target.kind === 'live' && settings ? (
        <ChatPanel
          login={target.login}
          thirdPartyEmotes={settings.player.thirdPartyEmotes}
          animatedEmotes={settings.player.animatedEmotes}
          note={chatNote}
        />
      ) : null}
    </div>
  );
}

function levelLabel(level: QualityLevel, t: (key: string) => string): string {
  if (level.index === audioOnlyLevel) return t('audioOnly');
  // Twitch's own name ("1080p60", "720p60", "480p"), as the macOS app shows it.
  return `${level.name}${level.isSource ? ` (${t('source')})` : ''}`;
}

/** The point below a button, in window coordinates, for a native menu. */
function below(element: HTMLElement): { x: number; y: number } {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 4 };
}

/** One of the picture's holders: the stage, the stream or an ad clip (also one just removed). */
function holdsPicture(node: EventTarget | null, stage: Element | null, stream: Element | null): boolean {
  return node instanceof Element && (node === stage || node === stream || node.classList.contains('stage-clip'));
}

/**
 * The focus is in one of a video's own controls: the video is the page's active element but does not
 * match :focus itself (measured on macOS, Electron 45).
 */
function inOwnControls(element: Element | null): boolean {
  return element instanceof HTMLVideoElement && !element.matches(':focus');
}

/**
 * Keyboard focus, which keeps the bar open: what matches :focus-visible – or a video when one of its
 * own controls took the focus during a key (the video itself does not match then; measured on macOS,
 * Electron 45).
 */
function keyboardFocus(target: Element, keyTurn: boolean): boolean {
  return isKeyboardFocus({
    focusVisible: target.matches(':focus-visible'),
    ownControls: inOwnControls(target),
    keyTurn,
  });
}

/** The page's focus is in `container` and matches :focus-visible (keyboard focus). */
function keyboardFocusIn(container: Element | null): boolean {
  const active = document.activeElement;
  return active !== null && container?.contains(active) === true && active.matches(':focus-visible');
}

/**
 * The bar shows on mouse movement (or a key) and hides 2.5 s later, 0.8 s after leaving; never while
 * a menu is open or it is pinned (the shield's popover, keyboard use in the stage).
 */
function useBarVisibility() {
  const [visible, setVisible] = useState(true);
  const timer = useRef<number | undefined>(undefined);
  const pinned = useRef(false);

  const schedule = useCallback((ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!pinned.current) setVisible(false);
    }, ms);
  }, []);

  // The same functions on every render: Tab from the main process and from the page's body calls
  // them from subscriptions.
  const pin = useCallback(() => {
    pinned.current = true;
    setVisible(true);
  }, []);
  const reveal = useCallback(() => {
    setVisible(true);
    schedule(hideAfterMs);
  }, [schedule]);

  useEffect(() => {
    schedule(hideAfterMs);
    return () => window.clearTimeout(timer.current);
  }, [schedule]);

  const unpin = () => {
    pinned.current = false;
    schedule(hideAfterMs);
  };

  return {
    visible,
    reveal,
    leave: () => schedule(hideAfterLeaveMs),
    pin,
    /** What barPin decided for an input in the stage. */
    follow: (change: PinChange) => {
      if (change === 'pin') pin();
      else if (change === 'unpin') unpin();
    },
    async withMenu<T>(show: () => Promise<T>): Promise<T> {
      // A menu opened from the keyboard: focus stays on its button, so the earlier pin stays too.
      const before = pinned.current;
      pinned.current = true;
      setVisible(true);
      try {
        return await show();
      } finally {
        pinned.current = before;
        if (!before) schedule(hideAfterMs);
      }
    },
  };
}

function BarIcon({
  icon,
  help,
  label,
  size = 13,
  menu = false,
  on,
  popover,
  iconClassName,
  className = '',
  buttonRef,
  children,
  onClick,
}: {
  icon: LucideIcon;
  /** The tooltip; also the name unless `label` gives one. */
  help: string;
  label?: string;
  /** A switch: on shows the accent symbol on a faint fill (the chat toggle). */
  on?: boolean;
  /** 13 as the reference's bar symbols; the "…" is drawn at 14 there. */
  size?: number;
  /** Opens a menu. */
  menu?: boolean;
  /** Opens a `Popover`: its id and whether it is open. */
  popover?: { id: string; open: boolean };
  iconClassName?: string;
  className?: string;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** Drawn over the symbol (the shield's count). */
  children?: ReactNode;
  onClick(event: MouseEvent<HTMLButtonElement>): void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={`bar-icon${on ? ' is-on' : ''}${className ? ` ${className}` : ''}`}
      title={help}
      aria-label={label ?? help}
      aria-haspopup={menu ? 'menu' : popover ? 'dialog' : undefined}
      aria-expanded={popover?.open}
      aria-controls={popover?.id}
      onClick={onClick}
    >
      <Icon icon={icon} size={size} className={iconClassName} />
      {children}
    </button>
  );
}

/**
 * The shield: the ad blocker's switch and counts, like uBlock's popup (the macOS app's
 * BlockerButton and BlockerPopover). The count on the shield is this stream's skipped breaks.
 */
function BlockerButton({
  enabled,
  stream,
  onOpenChange,
  onToggle,
}: {
  enabled: boolean;
  stream: { breaks: number; seconds: number };
  onOpenChange(open: boolean): void;
  onToggle(enabled: boolean): void;
}) {
  const { t, i18n } = useTranslation('player');
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [totals, setTotals] = useState<BlockerTotals>(emptyTotals);
  const number = (value: number) => formatNumber(value, i18n.language);
  const shield = enabled ? ShieldHalf : ShieldOff;
  const shieldClass = enabled ? 'shield-on' : 'shield-off';

  useEffect(() => {
    let alive = true;
    void window.lurk.blocker.state().then((state) => alive && setTotals(state.totals));
    const off = window.lurk.blocker.onChange((state) => setTotals(state.totals));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const close = useCallback(() => setOpen(false), []);
  useEffect(() => onOpenChange(open), [open]); // eslint-disable-line react-hooks/exhaustive-deps -- reports changes only

  return (
    <>
      <BarIcon
        buttonRef={anchor}
        icon={shield}
        iconClassName={shieldClass}
        className="blocker-shield"
        help={enabled ? t('blocker.on') : t('blocker.off')}
        label={t('blocker.name')}
        popover={{ id, open }}
        onClick={() => setOpen((value) => !value)}
      >
        {enabled && stream.breaks > 0 ? (
          <span className="shield-count" aria-hidden="true">
            {number(stream.breaks)}
          </span>
        ) : null}
      </BarIcon>
      <Popover
        id={id}
        open={open}
        anchor={anchor}
        label={t('blocker.name')}
        className="blocker-popover"
        // The player is dark in every appearance, its popover too (as on macOS).
        dark
        onClose={close}
      >
        <div className="blocker-popover-head">
          <Icon icon={shield} size={26} className={shieldClass} />
          <span className="blocker-popover-text">
            <span className="blocker-popover-title">{t('blocker.name')}</span>
            <span className="blocker-popover-detail">{enabled ? t('blocker.onDetail') : t('blocker.offDetail')}</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={enabled}
            aria-label={t('blocker.name')}
            onChange={(event) => onToggle(event.target.checked)}
          />
        </div>
        <hr className="blocker-popover-line" />
        <table className="blocker-popover-table">
          <thead>
            <tr>
              <td />
              <th scope="col">{t('blocker.thisStream')}</th>
              <th scope="col">{t('blocker.total')}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{t('blocker.breaks')}</th>
              <td>{number(stream.breaks)}</td>
              <td>{number(totals.adBreaks)}</td>
            </tr>
            <tr>
              <th scope="row">{t('blocker.hidden')}</th>
              <td>{formatDuration(stream.seconds)}</td>
              <td>{formatDuration(totals.adSeconds)}</td>
            </tr>
            <tr>
              <th scope="row">{t('blocker.requests')}</th>
              <td className="is-none">–</td>
              <td>{number(totals.blockedRequests)}</td>
            </tr>
          </tbody>
        </table>
        <p className="blocker-popover-note">{t('blocker.note')}</p>
        <button
          type="button"
          className="button blocker-popover-link"
          onClick={() => window.lurk.openSettings('blocker')}
        >
          <Icon icon={ListChecks} size={13} />
          {t('blocker.settings')}
        </button>
      </Popover>
    </>
  );
}

function BarDivider() {
  return <span className="bar-divider" aria-hidden="true" />;
}

/** While ads are skipped without a clip: the stream's preview image, dimmed, with a spinner. */
function AdWaitBackdrop({ url }: { url: string | null }) {
  // A fresh image: Twitch caches preview images for a while.
  const [fresh] = useState(() => (url ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : null));
  return (
    <div className="ad-backdrop" aria-hidden="true">
      {fresh ? <img src={fresh} alt="" /> : null}
      <div className="ad-dim" />
      <Spinner size="large" />
    </div>
  );
}

/**
 * While Lurk skips ads: what kind, what plays meanwhile and the time left (the macOS app's
 * AdSkipBanner). Bottom left, at the edge – not in the middle of the picture.
 */
function AdSkipBanner({
  kind,
  end,
  clipTitle,
}: {
  kind: 'preroll' | 'midroll';
  end: number | null;
  /** The clip that plays meanwhile; null without one. */
  clipTitle: string | null;
}) {
  const { t } = useTranslation('player');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const detail =
    clipTitle !== null
      ? t('clipDetail', { title: clipTitle || t('untitledClip') })
      : kind === 'preroll'
        ? t('prerollDetail')
        : t('midrollDetail');
  // Whole seconds left, cut off as the macOS app counts them.
  const seconds = end === null ? null : Math.max(0, Math.floor((end - now) / 1000));
  return (
    <FloatingPanel className="banner">
      <div className="banner-content" aria-hidden="true">
        <Icon icon={ShieldHalf} size={18} className="banner-icon" />
        <span className="banner-text">
          <span className="banner-title">{kind === 'preroll' ? t('prerollTitle') : t('midrollTitle')}</span>
          <span className="banner-detail">
            <span className="banner-detail-text">{detail}</span>
            {seconds === null ? null : <span className="banner-detail-time">{t('remainingTime', { seconds })}</span>}
          </span>
        </span>
      </div>
    </FloatingPanel>
  );
}

/** Clips that may fail to play in one break before the dimmed preview stays. */
const clipAttempts = 3;

/**
 * A popular clip of the channel while ads are skipped (the macOS app's AdFiller): random among the
 * ten most viewed, none twice in a break until all were seen, each no taller than `maxHeight` where
 * the clip offers that. `next` when one ends, `drop` when it cannot play – the next is tried, and
 * after three failures the dimmed preview stays. `maxHeight` is read at each pick, as macOS reads
 * the preferred quality: a change never replaces the clip that plays.
 */
function useAdClip(
  login: string | null,
  active: boolean,
  maxHeight: number,
): { clip: { slug: string; title: string; url: string } | null; next(): void; drop(): void } {
  const [clip, setClip] = useState<{ slug: string; title: string; url: string } | null>(null);
  const played = useRef(new Set<string>());
  const failures = useRef(0);
  const run = useRef(0);
  const height = useRef(maxHeight);
  height.current = maxHeight;
  const next = useCallback(() => {
    const current = ++run.current;
    if (!login) return;
    void (async () => {
      try {
        const clips = await window.lurk.twitch.adClips(login);
        for (const slug of pickClipSlugs(clips, played.current)) {
          const url = await window.lurk.twitch.clipSource(slug, height.current);
          if (current !== run.current) return;
          if (url) {
            played.current.add(slug);
            setClip({ slug, title: clips.find((entry) => entry.slug === slug)?.title ?? '', url });
            return;
          }
        }
      } catch {
        // No clip: the dimmed preview shows.
      }
      if (current === run.current) setClip(null);
    })();
  }, [login]);
  const drop = useCallback(() => {
    failures.current += 1;
    if (failures.current < clipAttempts) {
      next();
      return;
    }
    run.current += 1;
    setClip(null);
  }, [next]);
  useEffect(() => {
    if (active) next();
    else {
      run.current += 1;
      played.current.clear();
      failures.current = 0;
      setClip(null);
    }
  }, [active, next]);
  return { clip, next, drop };
}

function OfflinePanel({ channel, onPast }: { channel: ChannelDetails; onPast(): void }) {
  const { t, i18n } = useTranslation('player');
  const last = channel.lastBroadcast;
  const when = last?.startedAt ? formatRelative(last.startedAt, i18n.language) : null;
  return (
    <div className="stage-center message-area">
      <Avatar url={channel.ref.profileImageURL} size={80} />
      <h2 className="offline-title">{t('offline', { name: channel.ref.displayName })}</h2>
      {when ? (
        <p className="offline-text">
          {last?.title ? t('lastLiveTitle', { when, title: last.title }) : t('lastLive', { when })}
        </p>
      ) : null}
      <button type="button" className="button" onClick={onPast}>
        {t('pastBroadcasts')}
      </button>
    </div>
  );
}

/** "62.528 Zuschauer · live seit 1:23 h", or null before the stream is known. */
function liveDetails(channel: ChannelDetails | null, t: TFunction<'player'>, language: string): string | null {
  const stream = channel?.stream;
  if (!stream) return null;
  const parts = [t('shell:search.viewers', { value: formatNumber(stream.viewersCount, language) })];
  if (stream.startedAt) parts.push(t('liveSince', { value: formatUptime(stream.startedAt) }));
  return parts.join(' · ');
}

/** "2:03:04 · vor 3 Tagen · 1.234 Aufrufe". */
function vodDetails(vod: VideoDetails | null, t: TFunction<'player'>, language: string): string | null {
  if (!vod) return null;
  const parts = [formatDuration(vod.lengthSeconds)];
  if (vod.publishedAt) parts.push(formatRelative(vod.publishedAt, language));
  if (vod.viewCount !== null) parts.push(t('views', { value: formatNumber(vod.viewCount, language) }));
  return parts.join(' · ');
}

/** The strip under the picture: channel, title, category and numbers. */
function InfoStrip({
  title,
  channel,
  live,
  game,
  details,
  open,
}: {
  title: string;
  channel: ChannelRef | null;
  live: boolean;
  game: GameRef | null;
  details: string | null;
  open(route: Route): void;
}) {
  // "123.456", "2:03:04": in an element of its own, as it is the last to give way (player.css).
  const [number = ''] = details?.split(' ', 1) ?? [];
  return (
    <div className="info-strip">
      <Avatar url={channel?.profileImageURL ?? null} size={42} live={live} />
      <div className="info-text">
        <p className="info-title">{title}</p>
        <p className="info-line">
          {channel ? (
            <button
              type="button"
              className="link"
              onClick={() => open({ kind: 'channel', login: channel.login, displayName: channel.displayName })}
            >
              {channel.displayName}
            </button>
          ) : null}
          {game ? (
            <>
              <span className="info-dot">·</span>
              <button type="button" className="link" onClick={() => open({ kind: 'category', game })}>
                {game.displayName}
              </button>
            </>
          ) : null}
          {/* The dot only stands before something (the reference checks for empty details). */}
          {details ? (
            <>
              <span className="info-dot">·</span>
              <span className="info-details">
                <span className="info-number">{number}</span>
                <span className="info-rest">{details.slice(number.length)}</span>
              </span>
            </>
          ) : null}
        </p>
      </div>
      {channel ? (
        <div className="info-actions">
          <SubscribeButton channel={channel} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The ad-break switch (the macOS app's AdBreakBanner): while another subscribed channel shows, with
 * "Zurück" and "Bei B bleiben"; without one, only what happens (ads then play as they are).
 */
function AdBreakBanner({
  primary,
  channel,
  until,
  onBack,
  onStay,
}: {
  primary: string;
  /** The channel shown meanwhile; null without a clear one. */
  channel: string | null;
  until: number | null;
  onBack?(): void;
  onStay?(): void;
}) {
  const { t } = useTranslation('player');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = until === null ? null : Math.max(0, Math.floor((until - now) / 1000));
  return (
    <FloatingPanel className="banner">
      <div className="banner-content action-banner">
        <Icon icon={channel ? ArrowLeftRight : Megaphone} size={18} className="banner-icon" />
        <span className="banner-text" aria-hidden="true">
          <span className="banner-title">
            {channel ? t('detourTitle', { primary, channel }) : t('breakTitle', { primary })}
          </span>
          <span className="banner-detail">
            {channel ? (
              <span className="banner-detail-text">
                {seconds === null ? t('detourBackLater') : t('detourBack', { seconds })}
              </span>
            ) : (
              <>
                <span className="banner-detail-text">{t('noAlternative')}</span>
                {seconds === null ? null : (
                  <span className="banner-detail-time">{t('remainingTime', { seconds })}</span>
                )}
              </>
            )}
          </span>
        </span>
        {channel ? (
          <>
            <button type="button" className="button" title={t('detourReturnHelp', { primary })} onClick={onBack}>
              {t('detourReturn')}
            </button>
            <button type="button" className="button button-primary" onClick={onStay}>
              {t('detourStay', { channel })}
            </button>
          </>
        ) : null}
      </div>
    </FloatingPanel>
  );
}

/** While the channel prepares a raid. Follows RaidBanner of the macOS app. */
function RaidBanner({ source, raid, stay, goNow }: { source: string; raid: PendingRaid; stay(): void; goNow(): void }) {
  const { t, i18n } = useTranslation('chat');
  return (
    <FloatingPanel className="banner">
      <div className="banner-content action-banner">
        <Icon icon={Users} size={18} className="banner-icon" />
        <Avatar url={raid.target.profileImageURL} size={28} />
        <span className="banner-text">
          <span className="banner-title">{t('raidTitle', { source, target: raid.target.displayName })}</span>
          <span className="banner-detail">
            <span className="banner-detail-text">
              {raid.viewers > 0
                ? t('raidDetail', { viewers: formatNumber(raid.viewers, i18n.language) })
                : t('raidDetailNoViewers')}
            </span>
          </span>
        </span>
        <button type="button" className="button" title={t('stayHelp')} onClick={stay}>
          {t('stay')}
        </button>
        <button type="button" className="button button-primary" onClick={goNow}>
          {t('goNow')}
        </button>
      </div>
    </FloatingPanel>
  );
}

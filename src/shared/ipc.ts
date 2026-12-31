// The typed bridge between the interface (renderer) and the main process.
//
// The preload exposes exactly `LurkApi` as `window.lurk` – nothing else from Node or Electron
// reaches the page. Every channel the main process answers is listed in `Channel`, and the main
// process only answers frames that belong to the app itself (see src/main/security.ts).

import type { Language } from './language';
import type { CategoryWithTags, ContentType, BrowseStream, GameTag, StreamLanguage, StreamSort } from './browse';
import type { AdSwitchCandidate, HistoryRecord, LibraryState } from './library';
import type { BlockerEvent, BlockerState, FilterReport } from './blocker';
import type { DataNotice, DataState, FolderTarget } from './dataFiles';
import type { FollowsPhase } from './follows';
import type { LiveState } from './subscriptions';
import type {
  AdClip,
  ChannelDetails,
  ChannelRef,
  Game,
  LiveStream,
  PlaybackSource,
  PlayTarget,
  SearchResults,
  VideoDetails,
  VideoKind,
} from './models';
import type { Settings, SettingsPatch } from './settings';

export const Channel = {
  appInfo: 'app:info',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  settingsReset: 'settings:reset-appearance',
  settingsChanged: 'settings:changed',
  openSettings: 'window:open-settings',
  openExternal: 'app:open-external',
  command: 'app:command',
  twitchSearch: 'twitch:search',
  twitchChannel: 'twitch:channel',
  twitchVideo: 'twitch:video',
  twitchTop: 'twitch:top',
  twitchPlayback: 'twitch:playback',
  twitchAdClips: 'twitch:ad-clips',
  twitchClipSource: 'twitch:clip-source',
  twitchPlaylist: 'twitch:playlist',
  menuPopup: 'menu:popup',
  copyLink: 'app:copy-link',
  beep: 'app:beep',
  setFullScreen: 'window:set-full-screen',
  fullScreenChanged: 'window:full-screen-changed',
  windowVisible: 'window:visible',
  chatEmotes: 'chat:third-party-emotes',
  settingsShowTab: 'settings:show-tab',
  browseStreams: 'browse:streams',
  browseCategories: 'browse:categories',
  browseGenres: 'browse:genres',
  browseCategoryStreams: 'browse:category-streams',
  browseTags: 'browse:tags',
  twitchVideos: 'twitch:videos',
  twitchSegment: 'twitch:segment',
  twitchSegmentProgress: 'twitch:segment-progress',
  twitchCancelSegment: 'twitch:cancel-segment',
  libraryGet: 'library:get',
  libraryChanged: 'library:changed',
  libraryRecord: 'library:record',
  libraryRemove: 'library:remove',
  libraryClearHistory: 'library:clear-history',
  libraryClearProgress: 'library:clear-progress',
  librarySaveProgress: 'library:save-progress',
  libraryResume: 'library:resume',
  libraryWatchTime: 'library:watch-time',
  libraryResetWatchTime: 'library:reset-watch-time',
  libraryWatchTimeChanged: 'library:watch-time-changed',
  dataNotices: 'data:notices',
  dataNoticesChanged: 'data:notices-changed',
  dataState: 'data:state',
  dataShowInFolder: 'data:show-in-folder',
  adSwitchCandidates: 'subscriptions:ad-switch-candidates',
  subscribe: 'subscriptions:subscribe',
  unsubscribe: 'subscriptions:unsubscribe',
  unsubscribeAll: 'subscriptions:unsubscribe-all',
  liveGet: 'subscriptions:live',
  liveChanged: 'subscriptions:live-changed',
  liveRefresh: 'subscriptions:refresh',
  subscriptionsImport: 'subscriptions:import',
  subscriptionsExport: 'subscriptions:export',
  subscriptionsImportTwitch: 'subscriptions:import-twitch',
  followsPhase: 'follows:phase',
  followsPhaseChanged: 'follows:phase-changed',
  followsOpenActivation: 'follows:open-activation',
  followsCopyCode: 'follows:copy-code',
  followsConfirm: 'follows:confirm',
  followsRetry: 'follows:retry',
  followsClose: 'follows:close',
  licencesOpenSource: 'licences:open-source',
  licencesOpenChromium: 'licences:open-chromium',
  blockerState: 'blocker:state',
  blockerChanged: 'blocker:changed',
  blockerSaveFilters: 'blocker:save-filters',
  blockerReset: 'blocker:reset',
  blockerRecord: 'blocker:record',
  blockerCheckSocket: 'blocker:check-socket',
} as const;

export type Channel = (typeof Channel)[keyof typeof Channel];

/** How much of a segment has come, by the name the page gave the request. */
export interface SegmentProgress {
  request: string;
  loaded: number;
}

export type Platform = 'darwin' | 'win32' | 'linux';

export interface AppInfo {
  name: string;
  version: string;
  platform: Platform;
  /** The interface language the main process chose (menus use it too). */
  language: Language;
  versions: { electron: string; chrome: string; node: string };
  /** "Von Twitch übernehmen" is offered (Lurk's Twitch client id is set). */
  twitchImport: boolean;
}

/**
 * Menu and keyboard commands the main window acts on. 'escape' (every Escape while the main window
 * is in fullscreen) and 'tab' (every plain Tab in the main window: no Shift, Ctrl, Cmd or Alt) come
 * from the main process, which hears these keys also where the page does not – the video's own
 * controls keep their keys from it. Only the player acts on them, and only while the focus is in
 * those controls; the other listeners ignore them.
 */
export type AppCommand = 'toggle-sidebar' | 'go-back' | 'focus-search' | 'refresh' | 'escape' | 'tab';
export const appCommands: readonly AppCommand[] = [
  'toggle-sidebar',
  'go-back',
  'focus-search',
  'refresh',
  'escape',
  'tab',
];

export type SettingsTab = 'appearance' | 'playback' | 'replay' | 'blocker' | 'privacy' | 'data';
export const settingsTabs: readonly SettingsTab[] = ['appearance', 'playback', 'replay', 'blocker', 'privacy', 'data'];

/** An entry of a native menu the page asks the main process to show. */
export type MenuEntry =
  { type: 'item'; id: string; label: string; checked?: boolean; enabled?: boolean } | { type: 'separator' };

export interface LurkApi {
  appInfo(): Promise<AppInfo>;
  settings: {
    get(): Promise<Settings>;
    update(patch: SettingsPatch): Promise<Settings>;
    /** Asks in a system dialog first; true when it was reset and saved. */
    resetAppearance(): Promise<boolean>;
    onChange(listener: (settings: Settings) => void): () => void;
  };
  openSettings(tab?: SettingsTab): void;
  /** The settings window: another part of the app asked for a tab ("Lurk anpassen …"). */
  onSettingsTab(listener: (tab: SettingsTab) => void): () => void;
  /** Opens a twitch.tv page in the system browser (only https on twitch.tv). */
  openExternal(url: string): void;
  onCommand(listener: (command: AppCommand) => void): () => void;
  /** Copies a twitch.tv link to the clipboard. */
  copyLink(url: string): void;
  /** The system's short warning sound: what was typed cannot be used. */
  beep(): void;
  /** Shows a native menu at a point of the window; the chosen entry's id, or null. */
  showMenu(entries: MenuEntry[], at: { x: number; y: number }): Promise<string | null>;
  setFullScreen(on: boolean): void;
  onFullScreenChange(listener: (on: boolean) => void): () => void;
  /** Resolves once this window is on the screen: the page is ready before its window shows. */
  whenVisible(): Promise<void>;
  chat: {
    /** Emotes of BTTV, 7TV and FFZ for a channel (global ones included): name → id and image. */
    thirdPartyEmotes(roomId: string): Promise<Record<string, { id: string; url: string }>>;
  };
  browse: {
    streams(
      content: ContentType,
      language: StreamLanguage,
      sort: StreamSort,
      tag: string | null,
    ): Promise<BrowseStream[]>;
    /** The categories of a content type, of one genre (its id) when given. */
    categories(content: ContentType, genreId: string | null): Promise<CategoryWithTags[]>;
    /** The genres of the most watched categories, by name. */
    genres(): Promise<GameTag[]>;
    /** A category's box art and viewers with its live streams, of one tag when given. */
    categoryStreams(
      name: string,
      language: StreamLanguage,
      sort: StreamSort,
      tag: string | null,
    ): Promise<{ game: Game | null; streams: BrowseStream[] }>;
    tags(query: string): Promise<string[]>;
  };
  /** History and video positions (library.json), on this computer only. */
  library: {
    get(): Promise<LibraryState>;
    onChange(listener: (state: LibraryState) => void): () => void;
    /** The player: playback runs. Kept only while "Wiedergabeverlauf speichern" is on. */
    record(entry: HistoryRecord): void;
    remove(id: string): void;
    /**
     * Asks in a system dialog first; true when it was cleared, in library.json and with the copies of it
     * that Lurk put aside. What could not be deleted, a system message says.
     */
    clearHistory(): Promise<boolean>;
    clearProgress(): void;
    saveProgress(videoId: string, seconds: number, duration: number | null): void;
    /** Where a video starts again, or null (none, finished, or "Position merken" off). */
    resumePosition(videoId: string, duration: number | null): Promise<number | null>;
    /** The player: seconds of real playback of a channel (the ad-break switch's ranking). */
    addWatchTime(channelId: string, seconds: number): void;
    /** The settings window: watch time as it is counted (the rest of the library hears it every 30 s). */
    onWatchTime(listener: (watchTime: Record<string, number>) => void): () => void;
    /** Asks in a system dialog first; true when it was reset and saved. */
    resetWatchTime(): Promise<boolean>;
  };
  /** The files in Lurk's data folder. */
  data: {
    /**
     * Files that were set aside or blocked at this start, and those that cannot be saved, the most
     * important first. Handed over once: the window that asks shows them.
     */
    notices(): Promise<DataNotice[]>;
    /** The main window: there is a new one to ask for. */
    onNotice(listener: () => void): () => void;
    state(): Promise<DataState>;
    /** Shows a file in the system's file manager, or the data folder when there is no such file. */
    showInFolder(target: FolderTarget): void;
  };
  /** Subscriptions without an account (kept in library.json) and their live status. */
  subscriptions: {
    subscribe(channel: ChannelRef): void;
    unsubscribe(id: string): void;
    /** Asks in a system dialog first; true when all were removed and that is saved. */
    removeAll(): Promise<boolean>;
    live(): Promise<LiveState>;
    onLive(listener: (state: LiveState) => void): () => void;
    /** Asks Twitch now (⌘R on the Abos page). */
    refresh(): void;
    /** A system file dialog, then a system message with the result. */
    importFile(): Promise<void>;
    exportFile(format: 'json' | 'text'): Promise<void>;
    /** "Von Twitch übernehmen …": opens the import window, or brings it to the front. */
    importFromTwitch(): void;
    /** The ad-break switch's candidates: subscribed channels live now, most watched first. */
    adSwitchCandidates(excludingId: string): Promise<AdSwitchCandidate[]>;
  };
  /** The ad blocker: filters, log and totals (the switch is in settings). */
  blocker: {
    state(): Promise<BlockerState>;
    onChange(listener: (state: BlockerState) => void): () => void;
    /** "Übernehmen": saves the own filters and uses them at once. */
    saveFilters(text: string): Promise<FilterReport>;
    /** Asks in a system dialog first; true when it was reset and saved. */
    reset(): Promise<boolean>;
    /** The player: what it removed from a playlist or skipped. */
    record(event: BlockerEvent): void;
    /**
     * The chat, before it connects: the rule that blocks this WebSocket address, or null (blocker
     * off, or no rule). A block is counted and logged.
     */
    checkSocket(url: string): Promise<string | null>;
  };
  /** The import window's own page only (the main process refuses every other sender). */
  follows: {
    phase(): Promise<FollowsPhase>;
    onPhase(listener: (phase: FollowsPhase) => void): () => void;
    /** Opens twitch.tv/activate with the code shown, in the system browser. */
    openActivation(): void;
    copyCode(): void;
    /** "Übernehmen" after reading. */
    confirm(): void;
    retry(): void;
    close(): void;
  };
  /** The window "Lizenzen …". Both ways out are fixed in the main process: the page names no address. */
  licences: {
    /** Lurk's source on GitHub, in the system browser. */
    openSource(): void;
    /** Chromium's own page of its licences, in a window without this bridge. */
    openChromium(): void;
  };
  twitch: {
    search(term: string): Promise<SearchResults>;
    videos(login: string, kind: VideoKind): Promise<VideoDetails[]>;
    channel(login: string): Promise<ChannelDetails | null>;
    video(id: string): Promise<VideoDetails | null>;
    top(count: number): Promise<LiveStream[]>;
    /**
     * The master playlist address of a new session. `lowLatency` false turns Twitch's low latency
     * off – only the player's own live session follows the setting; everything else leaves it out.
     */
    playback(target: PlayTarget, source?: PlaybackSource, lowLatency?: boolean): Promise<string>;
    /** Popular clips of a channel, for ad breaks (asked once per channel while Lurk runs). */
    adClips(login: string): Promise<AdClip[]>;
    /** A clip's playable address, at most `maxHeight` high when the clip offers it. */
    clipSource(slug: string, maxHeight: number): Promise<string | null>;
    /** A playlist through the main process (Twitch refuses the app's origin). */
    playlist(url: string): Promise<{ status: number; text: string }>;
    /**
     * A video's segment through the main process (Twitch's video CDN refuses the app's origin). `request`:
     * a name of the page's own for it, to cancel it by. `onProgress` hears about once a second how many
     * bytes have come so far.
     */
    segment(
      url: string,
      request: string,
      onProgress: (loaded: number) => void,
    ): Promise<{ status: number; data: Uint8Array | null }>;
    /** Ends a segment's download that the page no longer waits for. */
    cancelSegment(request: string): void;
  };
}

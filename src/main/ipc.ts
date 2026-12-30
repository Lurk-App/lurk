import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import {
  Channel,
  settingsTabs,
  type AppInfo,
  type MenuEntry,
  type Platform,
  type SegmentProgress,
  type SettingsTab,
} from '@shared/ipc';
import type { PlayTarget } from '@shared/models';
import { dataFileNames, parseFolderTarget, type DataState } from '@shared/dataFiles';
import { defaultAppearance } from '@shared/theme';
import { formatNumber } from '@shared/format';
import { currentLanguage, menuFormat, menuPlural, menuText } from './i18n';
import { confirmed, onceAtATime, saved, tell } from './messages';
import { isTrustedSender, openExternal } from './security';
import { settingsStore } from './settingsStore';
import { isContentType, isStreamLanguage, isStreamSort, maxTagLength } from '@shared/browse';
import { thirdPartyEmotes } from './emotes';
import { browseStreams, categories, categoryPage, genres, searchTags } from './lists';
import { adSwitchCandidates, normalizeRecord } from '@shared/library';
import { videoKinds, type VideoKind } from '@shared/models';
import { normalizeLogin } from '@shared/subscriptions';
import { libraryStore } from './libraryStore';
import { openChromiumLicences, sourceUrl } from './licences';
import { liveMonitor } from './liveMonitor';
import { clearCache } from './network';
import { exportSubscriptions, importSubscriptions } from './subscriptionFiles';
import {
  adClips,
  channel,
  clipSource,
  fetchPlaylist,
  fetchSegment,
  playbackUrl,
  search,
  topStreams,
  video,
  videos,
} from './twitch';
import { isSocketAddress, parseBlockerEvent } from '@shared/blocker';
import { blocker } from './blocker';
import { dataNotices } from './dataNotices';
import { showInFolder } from './showInFolder';
import { followsClientId, followsImport } from './followsImport';
import { closeFollowsWindow, isFollowsPage, openFollowsWindow, openSettingsWindow, whenVisible } from './windows';

/** Registers a handler that refuses every caller except the app's own top frames. */
function handle<T>(channel: Channel, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => T): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error(`Refused ${channel} from ${event.senderFrame?.url ?? 'unknown'}`);
    return listener(event, ...args);
  });
}

const windowOf = (event: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender);

/** Registers an action with a question, a system message or a file dialog of its own, over the window it comes from. */
function handleAsking(
  channel: Channel,
  action: (owner: BrowserWindow | null, ...args: unknown[]) => Promise<unknown>,
): void {
  const once = onceAtATime(action);
  handle(channel, (event, ...args) => once(windowOf(event), ...args));
}

/**
 * Whether Lurk writes library.json in this session at all. While it is blocked (dataFile.ts), an import, a
 * deletion or a reset would be undone at the next start: a system message says so, and nothing happens.
 */
async function libraryOpen(owner: BrowserWindow | null): Promise<boolean> {
  if (!libraryStore.blocked) return true;
  await tell(owner, {
    type: 'warning',
    message: menuText('libraryBlockedTitle'),
    detail: menuText('libraryBlockedDetail'),
  });
  return false;
}

/**
 * Whether an import, a deletion or a reset in the library would last. When the last save failed, Lurk tries
 * once more, as the disk may have room again; when that fails too, a system message says so, and nothing
 * happens. A failure that comes only with the change itself: saved().
 */
async function libraryLasts(owner: BrowserWindow | null): Promise<boolean> {
  if (!(await libraryOpen(owner))) return false;
  if (libraryStore.failing) await libraryStore.flush();
  if (!libraryStore.failing) return true;
  await tell(owner, {
    type: 'warning',
    message: menuText('libraryUnsavedTitle'),
    detail: menuText('libraryUnsavedDetail'),
  });
  return false;
}

/** What ends each segment's download, by the name the page gave it. */
const segmentCancels = new Map<string, AbortController>();

/** Only twitch.tv pages leave the app through this bridge. */
function isTwitchPage(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === 'https:' && (host === 'twitch.tv' || host.endsWith('.twitch.tv'));
  } catch {
    return false;
  }
}

/** The import window's own calls: refused from every other page, the app's other windows included. */
function handleFollows(channel: Channel, listener: (event: IpcMainInvokeEvent) => unknown): void {
  handle(channel, (event) => {
    if (!isFollowsPage(event.sender)) throw new Error(`Refused ${channel} from another page`);
    return listener(event);
  });
}

export function registerIpc(): void {
  handle(Channel.appInfo, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform as Platform,
    language: currentLanguage(),
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
    twitchImport: followsClientId() !== '',
  }));

  handle(Channel.settingsGet, () => settingsStore.get());
  handle(Channel.settingsUpdate, (_event, patch) => settingsStore.update(patch));
  handleAsking(Channel.settingsReset, async (owner) => {
    const question = {
      message: menuText('resetTitle'),
      detail: menuText('resetDetail'),
      confirm: menuText('resetConfirm'),
    };
    if (!(await confirmed(owner, question))) return false;
    settingsStore.update({ appearance: defaultAppearance });
    return saved(owner, settingsStore, 'settings');
  });

  handle(Channel.subscribe, (_event, channel) => {
    const raw = (typeof channel === 'object' && channel !== null ? channel : {}) as Record<string, unknown>;
    const id = raw['id'];
    const login = typeof raw['login'] === 'string' ? normalizeLogin(raw['login']) : null;
    if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || !login) return;
    const name = raw['displayName'];
    const picture = raw['profileImageURL'];
    const added = libraryStore.subscribe([
      {
        id,
        login,
        displayName: typeof name === 'string' && name ? name.slice(0, 100) : login,
        profileImageURL: typeof picture === 'string' && picture.startsWith('https://') ? picture : null,
      },
    ]);
    // Who subscribes wants to see the channel's status at once.
    if (added) void liveMonitor.refresh();
  });
  handle(Channel.unsubscribe, (_event, id) => {
    if (typeof id !== 'string') return;
    libraryStore.unsubscribe(id);
    liveMonitor.forget(id);
  });
  handleAsking(Channel.unsubscribeAll, async (owner) => {
    const count = libraryStore.get().subscriptions.length;
    if (!count || !(await libraryLasts(owner))) return false;
    const question = {
      message:
        count === 1
          ? menuText('removeAllTitleOne')
          : menuFormat('removeAllTitle', { count: formatNumber(count, currentLanguage()) }),
      detail: menuText('removeAllDetail'),
      confirm: menuText('removeAllConfirm'),
    };
    if (!(await confirmed(owner, question))) return false;
    libraryStore.removeAllSubscriptions();
    liveMonitor.forgetAll();
    return saved(owner, libraryStore, 'library');
  });
  handle(Channel.liveGet, () => liveMonitor.get());
  handle(Channel.liveRefresh, () => void liveMonitor.refresh());
  handleAsking(Channel.subscriptionsImport, async (owner) => {
    if (await libraryLasts(owner)) await importSubscriptions(owner);
  });
  handleAsking(Channel.subscriptionsExport, (owner, format) =>
    exportSubscriptions(owner, format === 'text' ? 'text' : 'json'),
  );
  handleAsking(Channel.subscriptionsImportTwitch, async (owner) => {
    // Asked before the sign-in, not after it.
    if (followsClientId() && (await libraryLasts(owner))) openFollowsWindow();
  });
  handleFollows(Channel.followsPhase, () => followsImport.get());
  handleFollows(Channel.followsOpenActivation, () => followsImport.openActivation());
  handleFollows(Channel.followsCopyCode, () => followsImport.copyCode());
  handleFollows(Channel.followsConfirm, (event) => {
    const owner = windowOf(event);
    return followsImport.confirm(async () => {
      if (await saved(owner, libraryStore, 'library')) return true;
      // The message was the answer: there is no "done" to show.
      if (owner && !owner.isDestroyed()) owner.close();
      return false;
    });
  });
  handleFollows(Channel.followsRetry, () => followsImport.retry());
  handleFollows(Channel.followsClose, () => closeFollowsWindow());
  handle(Channel.blockerState, () => blocker.state());
  handle(Channel.blockerSaveFilters, (_event, text) => blocker.saveFilters(text));
  handle(Channel.blockerRecord, (_event, value) => {
    const event = parseBlockerEvent(value);
    if (event) blocker.record(event);
  });
  handle(Channel.blockerCheckSocket, (_event, url) => {
    if (!isSocketAddress(url)) throw new Error('Not a WebSocket address');
    return blocker.checkSocket(url);
  });
  handleAsking(Channel.blockerReset, async (owner) => {
    const question = {
      message: menuText('blockerResetTitle'),
      detail: menuText('blockerResetDetail'),
      confirm: menuText('blockerResetConfirm'),
    };
    if (!(await confirmed(owner, question))) return false;
    blocker.reset();
    return saved(owner, blocker, 'blockerTotals');
  });
  handle(Channel.libraryGet, () => libraryStore.get());
  handle(Channel.libraryRecord, (_event, entry) => {
    const record = normalizeRecord(entry);
    if (record) libraryStore.record(record);
  });
  handle(Channel.libraryRemove, (_event, id) => {
    if (typeof id === 'string') libraryStore.remove(id);
  });
  handleAsking(Channel.libraryClearHistory, async (owner) => {
    // Also when the last save failed: it says itself that the history is not deleted yet, and the cache goes.
    if (!(await libraryOpen(owner))) return false;
    const { names, count, listed } = libraryStore.copies();
    const undone = menuText('clearHistoryDetail');
    const question = {
      message: menuText('clearHistoryTitle'),
      detail: count ? `${menuPlural('clearHistoryCopies', count)} ${undone}` : undone,
      confirm: menuText('clearHistoryConfirm'),
    };
    if (!(await confirmed(owner, question))) return false;
    // The cache tells what was watched as well, whatever becomes of library.json.
    const [{ written, left }] = await Promise.all([libraryStore.clearHistory(names), clearCache()]);
    if (written && listed && !left.length) return true;
    const warn = (message: string, detail: string) => tell(owner, { type: 'warning', message, detail });
    if (!written) {
      const copiesStay = count || !listed ? [menuText('clearHistoryCopiesStay')] : [];
      const unsaved = menuFormat('unsaved', { file: dataFileNames.library });
      await warn(menuText('clearHistoryUnsavedTitle'), [unsaved, ...copiesStay].join(' '));
    } else if (!listed) {
      // Lurk may write in its folder, but not look into it: a copy that lies there is still there.
      await warn(menuText('clearHistoryCopiesUnknownTitle'), menuText('clearHistoryCopiesUnknown'));
    } else {
      // Not deleted, or a link, which Lurk leaves alone.
      const files = new Intl.ListFormat(currentLanguage()).format(left);
      await warn(menuText('clearHistoryCopiesLeftTitle'), menuFormat('clearHistoryCopiesLeft', { files }));
    }
    return false;
  });
  handleAsking(Channel.libraryClearProgress, async (owner) => {
    if (!(await libraryLasts(owner))) return;
    libraryStore.clearProgress();
    await saved(owner, libraryStore, 'library');
  });
  handle(Channel.librarySaveProgress, (_event, id, seconds, duration) => {
    if (typeof seconds !== 'number') return;
    libraryStore.saveProgress(requireId(id), seconds, typeof duration === 'number' && duration > 0 ? duration : null);
  });
  handle(Channel.libraryWatchTime, (_event, id, seconds) => {
    // At most one tick's worth at a time (the player counts every 5 s).
    if (typeof id === 'string' && /^\d{1,20}$/.test(id) && typeof seconds === 'number' && seconds > 0 && seconds <= 10)
      libraryStore.addWatchTime(id, seconds);
  });
  handleAsking(Channel.libraryResetWatchTime, async (owner) => {
    const question = {
      message: menuText('watchTimeResetTitle'),
      detail: menuText('watchTimeResetDetail'),
      confirm: menuText('watchTimeResetConfirm'),
    };
    if (!(await libraryLasts(owner)) || !(await confirmed(owner, question))) return false;
    libraryStore.resetWatchTime();
    return saved(owner, libraryStore, 'library');
  });
  handle(Channel.adSwitchCandidates, (_event, excludingId) => {
    const state = libraryStore.get();
    return adSwitchCandidates(
      state.subscriptions,
      liveMonitor.get().statuses,
      state.watchTime,
      typeof excludingId === 'string' ? excludingId : '',
    );
  });
  handle(Channel.libraryResume, (_event, id, duration) =>
    libraryStore.resumePosition(requireId(id), typeof duration === 'number' && duration > 0 ? duration : null),
  );
  handle(Channel.dataNotices, () => dataNotices.take());
  handle(Channel.dataState, (): DataState => ({
    libraryBlocked: libraryStore.blocked,
    libraryCopies: libraryStore.copies().count > 0,
    folder: app.getPath('userData'),
  }));
  handle(Channel.dataShowInFolder, (_event, value) => {
    const target = parseFolderTarget(value);
    if (!target) throw new Error('Invalid folder target');
    return showInFolder(target);
  });
  handle(Channel.twitchVideos, (_event, login, kind) =>
    videos(requireLogin(login), videoKinds.includes(kind as VideoKind) ? (kind as VideoKind) : 'ARCHIVE'),
  );

  handle(Channel.openSettings, (_event, tab) =>
    openSettingsWindow(settingsTabs.includes(tab as SettingsTab) ? (tab as SettingsTab) : undefined),
  );
  handle(Channel.openExternal, (_event, url) => {
    if (isTwitchPage(url)) openExternal(url);
  });
  handle(Channel.licencesOpenSource, () => openExternal(sourceUrl));
  handleAsking(Channel.licencesOpenChromium, openChromiumLicences);
  handle(Channel.twitchSearch, (_event, term) => search(typeof term === 'string' ? term : ''));
  handle(Channel.twitchChannel, (_event, login) => channel(requireLogin(login)));
  handle(Channel.twitchVideo, (_event, id) => video(requireId(id)));
  handle(Channel.twitchTop, (_event, count) => topStreams(typeof count === 'number' ? count : 1));
  handle(Channel.twitchPlayback, (_event, target, source, lowLatency) => {
    const checked = requireTarget(target);
    // Low latency: a boolean, or left out (on); what it means is asksLowLatency's (a video has none).
    if (lowLatency !== undefined && typeof lowLatency !== 'boolean') throw new Error('Invalid latency flag');
    // A second source exists for live channels only.
    return playbackUrl(checked, source === 'backup' && checked.kind === 'live' ? 'backup' : 'primary', lowLatency);
  });
  handle(Channel.twitchAdClips, (_event, login) => adClips(requireLogin(login)));
  handle(Channel.twitchClipSource, (_event, slug, maxHeight) => {
    if (typeof slug !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(slug)) throw new Error('Invalid clip');
    const height =
      typeof maxHeight === 'number' && Number.isFinite(maxHeight) ? Math.max(144, Math.min(4320, maxHeight)) : 1080;
    return clipSource(slug, height);
  });
  handle(Channel.twitchPlaylist, (_event, url) => fetchPlaylist(typeof url === 'string' ? url : ''));
  handle(Channel.twitchSegment, async (event, url, name) => {
    const request = String(name);
    const cancel = new AbortController();
    segmentCancels.set(request, cancel);
    try {
      return await fetchSegment(typeof url === 'string' ? url : '', cancel.signal, (loaded) => {
        if (event.sender.isDestroyed()) return;
        event.sender.send(Channel.twitchSegmentProgress, { request, loaded } satisfies SegmentProgress);
      });
    } finally {
      segmentCancels.delete(request);
    }
  });
  handle(Channel.twitchCancelSegment, (_event, name) => segmentCancels.get(String(name))?.abort());

  handle(Channel.chatEmotes, (_event, room) => {
    // Only while the setting is on: otherwise Lurk does not contact these services at all.
    if (!settingsStore.get().player.thirdPartyEmotes) return {};
    if (typeof room !== 'string' || !/^\d{1,20}$/.test(room)) throw new Error('Invalid room');
    return thirdPartyEmotes(room);
  });
  handle(Channel.browseStreams, (_event, content, language, sort, tag) =>
    browseStreams(
      isContentType(content) ? content : 'all',
      isStreamLanguage(language) ? language : '',
      isStreamSort(sort) ? sort : 'VIEWER_COUNT',
      tagOrNull(tag),
    ),
  );
  handle(Channel.browseCategories, (_event, content, genreId) =>
    categories(isContentType(content) ? content : 'all', requireGenre(genreId)),
  );
  handle(Channel.browseGenres, () => genres());
  handle(Channel.browseCategoryStreams, (_event, name, language, sort, tag) => {
    if (typeof name !== 'string' || name.length === 0 || name.length > 200) throw new Error('Invalid category');
    return categoryPage(
      name,
      isStreamLanguage(language) ? language : '',
      isStreamSort(sort) ? sort : 'VIEWER_COUNT',
      tagOrNull(tag),
    );
  });
  handle(Channel.browseTags, (_event, query) =>
    typeof query === 'string' && query.trim() ? searchTags(query.trim()) : [],
  );
  handle(Channel.copyLink, (_event, url) => {
    if (isTwitchPage(url)) clipboard.writeText(url);
  });
  handle(Channel.beep, () => shell.beep());
  handle(Channel.menuPopup, (event, entries, at) => popupMenu(event, entries, at));
  handle(Channel.setFullScreen, (event, on) => {
    windowOf(event)?.setFullScreen(on === true);
  });
  handle(Channel.windowVisible, (event) => whenVisible(windowOf(event)));
}

function requireLogin(value: unknown): string {
  if (typeof value === 'string' && /^[a-zA-Z0-9_]{1,25}$/.test(value)) return value;
  throw new Error('Invalid channel name');
}

function requireId(value: unknown): string {
  if (typeof value === 'string' && /^\d{1,20}$/.test(value)) return value;
  throw new Error('Invalid video id');
}

/** A tag streamers give, as the field takes it; anything else is none. */
function tagOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length <= maxTagLength ? value : null;
}

/** A genre's id (a content tag of Twitch's), or null for every genre. */
function requireGenre(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)) return value;
  throw new Error('Invalid genre');
}

function requireTarget(value: unknown): PlayTarget {
  const raw = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (raw['kind'] === 'live') return { kind: 'live', login: requireLogin(raw['login']) };
  if (raw['kind'] === 'vod') return { kind: 'vod', id: requireId(raw['id']) };
  throw new Error('Invalid play target');
}

/** A native menu at a point of the sender's window; resolves with the chosen id or null. */
function popupMenu(event: IpcMainInvokeEvent, entries: unknown, at: unknown): Promise<string | null> {
  const window = windowOf(event);
  const list = Array.isArray(entries) ? (entries.slice(0, 40) as MenuEntry[]) : [];
  const point = (typeof at === 'object' && at !== null ? at : {}) as { x?: unknown; y?: unknown };
  return new Promise((resolve) => {
    let chosen: string | null = null;
    const template: MenuItemConstructorOptions[] = list.flatMap((entry): MenuItemConstructorOptions[] => {
      if (entry?.type === 'separator') return [{ type: 'separator' }];
      if (entry?.type !== 'item' || typeof entry.id !== 'string' || typeof entry.label !== 'string') return [];
      const id = entry.id;
      return [
        {
          label: entry.label.slice(0, 200),
          type: typeof entry.checked === 'boolean' ? 'checkbox' : 'normal',
          checked: entry.checked === true,
          enabled: entry.enabled !== false,
          click: () => {
            chosen = id;
          },
        },
      ];
    });
    if (!window || template.length === 0) {
      resolve(null);
      return;
    }
    Menu.buildFromTemplate(template).popup({
      window,
      x: typeof point.x === 'number' ? Math.round(point.x) : undefined,
      y: typeof point.y === 'number' ? Math.round(point.y) : undefined,
      // The click handler runs before the menu reports it closed.
      callback: () => setTimeout(() => resolve(chosen), 0),
    });
  });
}

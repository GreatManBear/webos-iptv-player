// Keeps an On Air Hub account's profile in step with the app: the profile's
// history and saved titles come in when it is chosen, and changes made here go
// back, so the provider's other apps continue from the same place.
import type { Channel, PlaylistEntry, ResumeEntry, VodQueueItem, WatchlistKind } from '../types';
import { channelKey, favoriteKey } from '../utils/channel-identity';
import { createLogger } from '../utils/logger';
import { xtreamEpisodeUrl } from '../utils/xtream-url';
import {
  chooseOnAirProfile, isOnAirEvent, isOnAirUrl, loadOnAirFavorites, loadOnAirProfiles, loadOnAirRecent, onAirChannelId, onAirPositionsSent,
  sendOnAirFavorite, setTitleListener, storedOnAirOwner, storeOnAirOwner, chosenOnAirProfile,
  type OnAirHistory, type OnAirLogin, type OnAirProfile, type OnAirTitle,
} from './onair-bridge';
import { StorageService } from './storage-service';

const log = createLogger('OnAir');
const FINISHED_SHARE = 0.9;
// Raise this when an update changes which lists the catalog has: the TV keeps
// them for hours and would go on showing the old ones.
const CATALOG_LAYOUT = '3';
const CATALOG_LAYOUT_KEY = 'iptv_onair_catalog_layout';

export async function dropOutdatedCatalog(clear: () => Promise<void>): Promise<void> {
  try {
    if (localStorage.getItem(CATALOG_LAYOUT_KEY) === CATALOG_LAYOUT) return;
    await clear();
    localStorage.setItem(CATALOG_LAYOUT_KEY, CATALOG_LAYOUT);
  } catch (error) {
    log.warn('Saved lists could not be cleared', 'event=onair.catalog.clear_failed', error);
  }
}

export function isOnAirAccount(account: PlaylistEntry): boolean {
  return account.source === 'xtream' && !!account.xtream && isOnAirUrl(`${account.url}/`);
}

const MAIN_HOST = /^https?:\/\/(?:www\.)?onairhub\.io(?::\d+)?\/?$/i;
const OTHER_HOST = /^https?:\/\/(?:www\.)?(?:starlite\.best|oahwp\.io)(?::\d+)?\/?$/i;
const LIST_LINK = /^https?:\/\/(?:www\.)?(?:starlite\.best|onairhub\.io|oahwp\.io)\/api\/list\/([^/?#]+)\/([^/?#]+)/i;

/** A login saved earlier as the service's list link, or under one of its other
 *  addresses, becomes the On Air Hub account. The older entries stay, turned off. */
export function adoptOnAirLogin(playlists: PlaylistEntry[]): { playlists: PlaylistEntry[]; account: string } | null {
  if (playlists.some(p => p.source === 'xtream' && p.xtream && p.enabled !== false && MAIN_HOST.test(p.url))) return null;
  const loginIn = (p: PlaylistEntry): OnAirLogin | null => {
    if (p.enabled === false) return null;
    if (p.source === 'xtream') return p.xtream && OTHER_HOST.test(p.url) ? p.xtream : null;
    const link = p.source === 'upload' ? null : LIST_LINK.exec(p.url);
    return link && { username: decodeURIComponent(link[1]), password: decodeURIComponent(link[2]) };
  };
  const saved = playlists.filter(p => loginIn(p));
  // The list's own login has loaded channels before; another address may never have.
  const from = saved.find(p => !/oahwp\.io/i.test(p.url)) ?? saved[0];
  if (!from) return null;
  const { username, password } = loginIn(from)!;
  let id = 'onair';
  while (playlists.some(p => p.id === id)) id += '-1';
  return {
    account: id,
    playlists: [
      { id, name: 'On Air Hub', url: 'https://onairhub.io', source: 'xtream', xtream: { username, password, liveOutput: 'm3u8' } },
      ...playlists.map(p => (saved.includes(p) ? { ...p, enabled: false } : p)),
    ],
  };
}

function loginOf(account: PlaylistEntry): OnAirLogin {
  return { username: account.xtream!.username, password: account.xtream!.password };
}

function episodeItem(account: PlaylistEntry, show: OnAirTitle, index: number): VodQueueItem {
  const e = show.episodes[index];
  const id = `${show.id}~${String(e.season)}~${String(e.episode)}`;
  const code = `S${String(e.season)}E${String(e.episode)}`;
  return {
    url: xtreamEpisodeUrl({ baseUrl: account.url, ...loginOf(account) }, id, 'm3u8'),
    title: e.title ? `${show.name} — ${code} — ${e.title}` : `${show.name} — ${code}`,
    poster: e.image || show.poster,
    accountId: account.id,
    itemId: id,
    kind: 'episode',
    parentalItemId: show.id,
    subtitles: [],
    searchMeta: { season: e.season, episode: e.episode, imdbId: show.id },
    episodeTitle: e.title || undefined,
    watchlistOwner: { kind: 'series', itemId: show.id, name: show.name, poster: show.poster },
  };
}

function resumeOf(item: VodQueueItem, position: number, duration: number, updatedAt: number): ResumeEntry {
  return {
    accountId: item.accountId, kind: item.kind, itemId: item.itemId,
    name: item.title, poster: item.poster, ext: 'm3u8',
    position, duration, updatedAt,
    watchlistOwner: item.watchlistOwner,
    season: item.searchMeta?.season,
    episode: item.searchMeta?.episode,
    imdbId: item.searchMeta?.imdbId,
  };
}

function importMovie(account: PlaylistEntry, movie: OnAirTitle, history: OnAirHistory): void {
  const duration = movie.minutes * 60;
  const local = StorageService.getResume(account.id, 'vod', movie.id);
  if (!history.seconds || (local && local.updatedAt >= history.watchedAt)) return;
  if (duration && history.seconds >= duration * FINISHED_SHARE) {
    StorageService.setCatalogMark(account.id, 'vod', movie.id, { watched: true });
    StorageService.clearResume(account.id, 'vod', movie.id);
    return;
  }
  StorageService.setResume({
    accountId: account.id, kind: 'vod', itemId: movie.id, name: movie.name, poster: movie.poster,
    ext: 'm3u8', position: history.seconds, duration, updatedAt: history.watchedAt, imdbId: movie.id,
  });
}

function importShow(account: PlaylistEntry, show: OnAirTitle, history: OnAirHistory): void {
  const watched = history.episodes.filter(e => e.watched)
    .map(e => `${show.id}~${String(e.season)}~${String(e.episode)}`);
  if (watched.length) StorageService.setCatalogMarks(account.id, 'episode', watched, { watched: true });

  const last = history.recent;
  if (!last) return;
  const locals = StorageService.getResumeList(account.id).filter(r => r.watchlistOwner?.itemId === show.id);
  if (locals.some(r => r.updatedAt >= history.watchedAt)) return;
  let index = show.episodes.findIndex(e => e.season === last.season && e.episode === last.episode);
  if (index < 0) return;
  let position = last.seconds;
  let duration = show.episodes[index].minutes * 60;
  // A finished episode hands the series' place to the next one.
  if (duration ? position >= duration * FINISHED_SHARE : last.watched) {
    index++;
    position = 0;
    duration = (show.episodes[index]?.minutes ?? 0) * 60;
  }
  for (const r of locals) StorageService.clearResume(account.id, 'episode', r.itemId);
  if (index >= show.episodes.length) return;
  const queue: VodQueueItem[] = [];
  for (let i = index + 1; i < show.episodes.length; i++) queue.push(episodeItem(account, show, i));
  StorageService.setResume({
    ...resumeOf(episodeItem(account, show, index), position, duration, history.watchedAt),
    episodeQueue: queue,
  }, { keepStart: true });
}

function importTitle(account: PlaylistEntry, title: OnAirTitle): void {
  if (!title.history) return;
  if (title.kind === 'vod') importMovie(account, title, title.history);
  else importShow(account, title, title.history);
}

function importSaved(account: PlaylistEntry, kind: WatchlistKind, titles: OnAirTitle[]): void {
  const remote = new Set(titles.map(title => title.id));
  const local = new Set(StorageService.getWatchlist(account.id, kind).map(entry => entry.itemId));
  for (const id of Array.from(local)) if (!remote.has(id) && !isOnAirEvent(id)) StorageService.removeWatchlist(account.id, kind, id);
  // Later additions sort first, as the provider lists them.
  titles.forEach((title, index) => {
    if (local.has(title.id)) return;
    StorageService.toggleWatchlist({
      accountId: account.id, kind, itemId: title.id, name: title.name, poster: title.poster,
      rating: title.rating, categoryId: '', addedAt: Date.now() - index,
      ...(kind === 'vod' ? { containerExtension: 'm3u8' } : {}),
    });
  });
}

// The titles each account's profile watched last, as the service lists them.
const recentByAccount = new Map<string, OnAirTitle[]>();

// Counts the titles saved or removed on this TV, and those the service has not heard of yet.
let savedChanges = 0;
let savedSending = 0;

function clearLocal(accountId: string): void {
  StorageService.clearResumeList(accountId);
  StorageService.clearWatchlist(accountId);
  for (const kind of ['vod', 'episode'] as const) {
    const ids = Array.from(StorageService.catalogMarkIds(accountId, kind, 'watched'));
    if (ids.length) StorageService.setCatalogMarks(accountId, kind, ids, { watched: false });
  }
}

export const OnAirAccount = {
  profiles(account: PlaylistEntry): Promise<OnAirProfile[]> {
    return loadOnAirProfiles(loginOf(account));
  },

  current(account: PlaylistEntry): Promise<number> {
    return chosenOnAirProfile(loginOf(account));
  },

  /** Makes `profile` the account's profile and brings its history and saved titles in. */
  async choose(account: PlaylistEntry, profile: number): Promise<void> {
    const login = loginOf(account);
    // They go to the profile that is current when they are sent.
    await onAirPositionsSent();
    await chooseOnAirProfile(login, profile);
    // Another profile's place in a title must neither show nor be sent back.
    const owner = await storedOnAirOwner(account.id);
    if (owner !== profile) {
      recentByAccount.delete(account.id);
      clearLocal(account.id);
      if (owner) StorageService.swapProfileChannels(`${account.id}#${String(owner)}`, `${account.id}#${String(profile)}`);
      await storeOnAirOwner(account.id, profile);
    }
    setTitleListener((username, title) => {
      if (username === login.username) importTitle(account, title);
    });
    const [recent, movies, shows] = await Promise.all([
      loadOnAirRecent(login), loadOnAirFavorites(login, 'vod'), loadOnAirFavorites(login, 'series'),
    ]);
    if (await chosenOnAirProfile(login) !== profile) return;
    recentByAccount.set(account.id, recent);
    for (const title of recent) importTitle(account, title);
    importSaved(account, 'vod', movies);
    importSaved(account, 'series', shows);
    log.info('Profile synced', 'event=onair.profile.synced', `recent=${String(recent.length)}`,
      `saved=${String(movies.length + shows.length)}`);
  },

  recent(account: PlaylistEntry): OnAirTitle[] {
    return recentByAccount.get(account.id) ?? [];
  },

  /** Brings in what the profile watched elsewhere since. */
  async refreshRecent(account: PlaylistEntry): Promise<void> {
    const login = loginOf(account);
    const profile = await chosenOnAirProfile(login);
    if (!profile || await storedOnAirOwner(account.id) !== profile) return;
    const recent = await loadOnAirRecent(login);
    if (await chosenOnAirProfile(login) !== profile || await storedOnAirOwner(account.id) !== profile) return;
    recentByAccount.set(account.id, recent);
    for (const title of recent) importTitle(account, title);
  },

  /** Brings in what the profile watched and saved elsewhere; resolves to whether anything changed. */
  async refresh(account: PlaylistEntry): Promise<boolean> {
    const changes = savedSending ? -1 : savedChanges;
    const login = loginOf(account);
    const profile = await chosenOnAirProfile(login);
    if (!profile || await storedOnAirOwner(account.id) !== profile) return false;
    const [recent, movies, shows] = await Promise.all([
      loadOnAirRecent(login), loadOnAirFavorites(login, 'vod'), loadOnAirFavorites(login, 'series'),
    ]);
    if (await chosenOnAirProfile(login) !== profile || await storedOnAirOwner(account.id) !== profile) return false;
    const state = (): string => JSON.stringify([
      StorageService.getResumeList(account.id).map(entry => [entry.itemId, entry.updatedAt]),
      StorageService.getWatchlist(account.id, 'vod').map(entry => entry.itemId),
      StorageService.getWatchlist(account.id, 'series').map(entry => entry.itemId),
    ]);
    const before = state();
    recentByAccount.set(account.id, recent);
    for (const title of recent) importTitle(account, title);
    // A title saved or removed here meanwhile is newer than these lists.
    if (changes === savedChanges) {
      importSaved(account, 'vod', movies);
      importSaved(account, 'series', shows);
    }
    return state() !== before;
  },

  /** Channel favorites need the channel list, so they follow its load. */
  async syncChannels(account: PlaylistEntry, channels: Channel[]): Promise<void> {
    const login = loginOf(account);
    if (!await chosenOnAirProfile(login)) return;
    const remote = new Set((await loadOnAirFavorites(login, 'live')).map(title => title.id));
    const owned = new Set<string>();
    const wanted: string[] = [];
    for (const channel of channels) {
      const id = channel.playlistIds.includes(account.id) ? onAirChannelId(channel.url) : null;
      if (!id) continue;
      const key = channelKey(channel);
      owned.add(key);
      if (remote.has(id)) wanted.push(key);
    }
    const before = StorageService.getFavorites();
    const next = before.filter(key => !owned.has(key) || wanted.includes(key));
    for (const key of wanted) if (!next.includes(key)) next.push(key);
    if (next.join() !== before.join()) StorageService.setFavorites(next);
  },

  savedChanged(owner: PlaylistEntry | string, kind: WatchlistKind, itemId: string): void {
    savedChanges++;
    const account = typeof owner === 'string'
      ? StorageService.getPlaylists().find(entry => entry.id === owner) : owner;
    if (!account || !isOnAirAccount(account)) return;
    savedSending++;
    void sendOnAirFavorite(loginOf(account), kind, itemId, StorageService.isWatchlisted(account.id, kind, itemId))
      .then(() => { savedSending--; });
  },

  favoriteChanged(channel: Channel): void {
    const id = onAirChannelId(channel.url);
    const account = id && StorageService.getPlaylists()
      .find(entry => channel.playlistIds.includes(entry.id) && isOnAirAccount(entry));
    if (!id || !account) return;
    const favorites = StorageService.getFavorites();
    void sendOnAirFavorite(loginOf(account), 'live', id, favorites.includes(favoriteKey(channel, favorites)));
  },
};

// What the Recent section lists: the profile's watched titles as the service
// keeps them, with the place this app saved since on top.
import type { PlaylistEntry } from '../types';
import { isOnAirAccount, OnAirAccount } from './onair-account';
import { catalogParentalRequest, isResumeConcealed, ParentalControlService } from './parental-control';
import { StorageService } from './storage-service';

export interface RecentTitle {
  kind: 'vod' | 'series';
  id: string;
  name: string;
  poster: string;
  ext: string;
  /** The episode to go on with; absent for a movie. */
  season?: number;
  episode?: number;
  /** 0..1 through the movie or episode. */
  progress: number;
  watched: boolean;
  updatedAt: number;
}

export function recentTitles(account: PlaylistEntry): RecentTitle[] {
  const found = new Map<string, RecentTitle>();
  for (const title of isOnAirAccount(account) ? OnAirAccount.recent(account) : []) {
    if (title.kind === 'live' || !title.history) continue;
    if (ParentalControlService.isConcealed(catalogParentalRequest(title.kind, {
      accountId: account.id, categoryId: '', name: title.name, id: title.id,
    }))) continue;
    found.set(`${title.kind}|${title.id}`, {
      kind: title.kind, id: title.id, name: title.name, poster: title.poster, ext: 'm3u8',
      progress: 0, watched: true, updatedAt: title.history.watchedAt,
    });
  }
  // A place still kept means the title is not finished.
  for (const entry of StorageService.getResumeList(account.id)) {
    if (isResumeConcealed(entry)) continue;
    const owner = entry.watchlistOwner;
    const series = entry.kind === 'episode';
    if (series && !owner) continue;
    const kind = series ? 'series' : 'vod';
    const id = series ? owner!.itemId : entry.itemId;
    const key = `${kind}|${id}`;
    const known = found.get(key);
    if (known && !known.watched && known.updatedAt >= entry.updatedAt) continue;
    found.set(key, {
      kind, id,
      name: (series && owner?.name) || entry.name,
      poster: (series && owner?.poster) || entry.poster,
      ext: entry.ext,
      ...(series ? { season: entry.season, episode: entry.episode } : {}),
      progress: entry.duration > 0 ? Math.min(1, entry.position / entry.duration) : 0,
      watched: false,
      updatedAt: Math.max(entry.updatedAt, known?.updatedAt ?? 0),
    });
  }
  return Array.from(found.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

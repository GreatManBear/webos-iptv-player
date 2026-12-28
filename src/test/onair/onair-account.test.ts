// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installOnAirBridge } from '../../services/onair-bridge';
import { adoptOnAirLogin, dropOutdatedCatalog, OnAirAccount } from '../../services/onair-account';
import { StorageService } from '../../services/storage-service';
import type { PlaylistEntry } from '../../types';

const account: PlaylistEntry = {
  id: 'acc', name: 'Hub', url: 'http://onairhub.io', source: 'xtream', xtream: { username: 'user', password: 'pass' },
};
const meta = (id: string, title: string, runtime = '100'): object => ({ imdb_id: id, title, runtime, poster: `${id}.png` });
const when = '2030-01-01T10:00:00.123456Z';
const episodes = [[1, 2, 3].map(episode => ({ season: 1, episode, title: `E${String(episode)}`, duration: 40 }))];
let last = { season: 1, episode: 1, seconds: 600, looks_watched: false };
let sent: string[] = [];
let profile: string | null = null;

const scope = {
  fetch: vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('https://easy-play.cc/api', '');
    profile = new Headers(init?.headers).get('X-API-PROFILE');
    if (init?.method && init.method !== 'GET' && path !== '/login') sent.push(`${init.method} ${path} as ${String(profile)}`);
    const data: Record<string, unknown> = {
      '/login': { token: 'token' },
      '/history/movies/recent': profile === '2'
        ? [{ meta: meta('tt1', 'Movie'), history: { last_watched_at: when, data: { seconds: 1200 } } }] : [],
      '/history/tvshows/recent': profile === '2'
        ? [{ meta: meta('tt2', 'Show'), meta_episodes: episodes, history: { last_watched_at: when, data: { '1-1': last }, recent: last } }] : [],
      '/favorite/tvshow/list/0/100': profile === '2' ? [{ meta: meta('tt2', 'Show') }] : [],
    };
    return Promise.resolve(new Response(JSON.stringify({ data: data[path] ?? [] })));
  }) as unknown as typeof fetch,
};
installOnAirBridge(scope);

describe('On Air Hub profile sync', () => {
  beforeEach(async () => {
    localStorage.clear();
    StorageService.setPlaylists([account]);
    last = { season: 1, episode: 1, seconds: 600, looks_watched: false };
    await OnAirAccount.choose(account, 3);
    sent = [];
  });

  it('brings in places and saved titles', async () => {
    await OnAirAccount.choose(account, 2);
    expect(StorageService.getResume('acc', 'vod', 'tt1')).toMatchObject({ position: 1200, duration: 6000, name: 'Movie' });
    expect(StorageService.getResume('acc', 'episode', 'tt2~1~1')).toMatchObject({ position: 600, season: 1 });
    expect(StorageService.getResume('acc', 'episode', 'tt2~1~1')?.episodeQueue?.map(e => e.itemId)).toEqual(['tt2~1~2', 'tt2~1~3']);
    expect(StorageService.isWatchlisted('acc', 'series', 'tt2')).toBe(true);
    expect(sent).toEqual([]);
  });

  it('looks again at what other devices watched and saved', async () => {
    await OnAirAccount.choose(account, 2);
    expect(await OnAirAccount.refresh(account)).toBe(false);
    StorageService.clearResume('acc', 'vod', 'tt1');
    StorageService.removeWatchlist('acc', 'series', 'tt2');
    expect(await OnAirAccount.refresh(account)).toBe(true);
    expect(StorageService.getResume('acc', 'vod', 'tt1')).toMatchObject({ position: 1200 });
    expect(StorageService.isWatchlisted('acc', 'series', 'tt2')).toBe(true);
  });

  it('keeps a title saved here while it looks', async () => {
    await OnAirAccount.choose(account, 2);
    const refreshing = OnAirAccount.refresh(account);
    StorageService.toggleWatchlist({ accountId: 'acc', kind: 'vod', itemId: 'tt9', name: 'New', poster: '', rating: '', categoryId: '', addedAt: 1 });
    OnAirAccount.savedChanged(account, 'vod', 'tt9');
    await refreshing;
    expect(StorageService.isWatchlisted('acc', 'vod', 'tt9')).toBe(true);
  });

  it('moves on from a finished episode', async () => {
    last = { season: 1, episode: 1, seconds: 2390, looks_watched: true };
    await OnAirAccount.choose(account, 2);
    expect(StorageService.isWatched('acc', 'episode', 'tt2~1~1')).toBe(true);
    expect(StorageService.getResumeList('acc').map(r => r.itemId)).toContain('tt2~1~2');
  });

  it('keeps a newer place from this TV', async () => {
    await OnAirAccount.choose(account, 2);
    const mine = StorageService.getResume('acc', 'vod', 'tt1')!;
    StorageService.setResume({ ...mine, position: 3000, updatedAt: mine.updatedAt + 1000 });
    await OnAirAccount.choose(account, 2);
    expect(StorageService.getResume('acc', 'vod', 'tt1')?.position).toBe(3000);
  });

  it('does not show one profile the places of another', async () => {
    await OnAirAccount.choose(account, 2);
    await OnAirAccount.choose(account, 3);
    expect(StorageService.getResumeList('acc')).toEqual([]);
    expect(StorageService.getWatchlist('acc', 'series')).toEqual([]);
  });

  it('sends a removed title to the chosen profile', async () => {
    await OnAirAccount.choose(account, 2);
    StorageService.removeWatchlist('acc', 'series', 'tt2');
    OnAirAccount.savedChanged('acc', 'series', 'tt2');
    await vi.waitFor(() => expect(sent).toEqual(['DELETE /favorite/tvshow/tt2 as 2']));
  });
});

describe('a login saved before', () => {
  const xtream = { username: 'user', password: 'pass' };

  it('becomes the On Air Hub account, with the older entries turned off', () => {
    const other: PlaylistEntry = { id: 'x', name: 'Other', url: 'https://tv.example/a.m3u' };
    const refused: PlaylistEntry = { id: 'r', name: 'Hub', url: 'http://oahwp.io', source: 'xtream', xtream: { username: 'bad', password: 'bad' } };
    const list: PlaylistEntry = { id: 'l', name: 'List', url: 'https://starlite.best', source: 'xtream', xtream };
    const adopted = adoptOnAirLogin([refused, list, other])!;
    expect(adopted.playlists).toEqual([
      { id: 'onair', name: 'On Air Hub', url: 'https://onairhub.io', source: 'xtream', xtream: { ...xtream, liveOutput: 'm3u8' } },
      { ...refused, enabled: false }, { ...list, enabled: false }, other,
    ]);
    expect(adopted.account).toBe('onair');
    expect(adoptOnAirLogin(adopted.playlists)).toBeNull();
  });

  it('is read from a list link', () => {
    const link: PlaylistEntry = { id: 'l', name: 'List', url: 'https://onairhub.io/api/list/us%40er/pass/m3u8/livetv' };
    expect(adoptOnAirLogin([link])?.playlists[0].xtream).toMatchObject({ username: 'us@er', password: 'pass' });
  });

  it('leaves an account in use and other providers alone', () => {
    expect(adoptOnAirLogin([account])).toBeNull();
    expect(adoptOnAirLogin([{ id: 'x', name: 'Other', url: 'https://tv.example/a.m3u' }])).toBeNull();
  });
});

describe('dropOutdatedCatalog', () => {
  beforeEach(() => { localStorage.clear(); });

  it('clears the lists saved by an earlier version once', async () => {
    const clear = vi.fn<() => Promise<void>>().mockResolvedValue();
    await dropOutdatedCatalog(clear);
    await dropOutdatedCatalog(clear);
    expect(clear).toHaveBeenCalledOnce();
  });

  it('starts anyway and tries again next time when clearing fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const clear = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('e1')).mockResolvedValue();
    await dropOutdatedCatalog(clear);
    expect(warn.mock.calls.flat()).toContain('event=onair.catalog.clear_failed');
    await dropOutdatedCatalog(clear);
    expect(clear).toHaveBeenCalledTimes(2);
  });
});

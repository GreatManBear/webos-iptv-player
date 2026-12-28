import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaylistEntry, ResumeEntry } from '../../types';

const state = vi.hoisted(() => ({ recent: [] as unknown[], resume: [] as unknown[] }));
vi.mock('../../services/onair-account', () => ({
  isOnAirAccount: () => true,
  OnAirAccount: { recent: () => state.recent },
}));
vi.mock('../../services/storage-service', () => ({ StorageService: { getResumeList: () => state.resume } }));
vi.mock('../../services/parental-control', () => ({
  catalogParentalRequest: (_kind: string, item: unknown) => item,
  isResumeConcealed: () => false,
  ParentalControlService: { isConcealed: (item: { name: string }) => item.name === 'Hidden' },
}));
import { recentTitles } from '../../services/recent-titles';

const account = { id: 'a', name: 'Hub', url: 'https://onairhub.io', source: 'xtream' } as PlaylistEntry;
const watched = (kind: string, id: string, name: string, watchedAt: number) => (
  { kind, id, name, poster: '', rating: '', minutes: 0, episodes: [], history: { watchedAt, seconds: 0, recent: null, episodes: [] } });

describe('recent titles', () => {
  beforeEach(() => { state.recent = []; state.resume = []; });

  it('lists finished titles beside the ones with a place, newest first', () => {
    state.recent = [watched('vod', 'tt1', 'Done', 10), watched('series', 'tt9', 'Show', 20), watched('vod', 'tt3', 'Hidden', 99)];
    state.resume = [
      { accountId: 'a', kind: 'episode', itemId: 'tt9~2~3', name: 'Show — S2E3', poster: '', ext: 'm3u8', position: 30, duration: 60,
        updatedAt: 20, season: 2, episode: 3, watchlistOwner: { kind: 'series', itemId: 'tt9', name: 'Show', poster: 'p' } },
      { accountId: 'a', kind: 'vod', itemId: 'tt2', name: 'New', poster: '', ext: 'mp4', position: 5, duration: 0, updatedAt: 40 },
    ] as ResumeEntry[];
    expect(recentTitles(account).map(({ id, progress, watched: done, season, episode }) => [id, progress, done, season, episode])).toEqual([
      ['tt2', 0, false, undefined, undefined], ['tt9', 0.5, false, 2, 3], ['tt1', 0, true, undefined, undefined],
    ]);
  });

  it('shows a show once, at the episode watched last', () => {
    const at = (episode: number, updatedAt: number) => ({
      accountId: 'a', kind: 'episode', itemId: `tt9~1~${String(episode)}`, name: 'x', poster: '', ext: 'm3u8', position: 1, duration: 2,
      updatedAt, season: 1, episode, watchlistOwner: { kind: 'series', itemId: 'tt9', name: 'Show', poster: '' },
    });
    state.resume = [at(5, 50), at(4, 40)];
    expect(recentTitles(account).map(item => item.episode)).toEqual([5]);
  });
});

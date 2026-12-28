import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OnAirGame } from '../../services/onair-bridge';
import { gameChannels, isLiveGame } from '../../services/onair-sports';
import { PlaylistService } from '../../services/playlist-service';
import type { Channel } from '../../types';

const channel = (id: string, name: string): Channel => ({
  id, name, logo: '', group: '', url: `https://onairhub.io/live/user/pass/${id}.m3u8`, extras: null,
  playlistIds: ['acc'], catchup: '', catchupSource: '', catchupDays: 0,
});
const game = (channels: OnAirGame['channels']): OnAirGame => ({
  id: '1', name: '', venue: '', picture: '', startsAt: 1000, ended: false, channels,
  teams: [{ name: 'Metro Alphas', logo: '', score: '' }, { name: 'Coast Bravos', logo: '', score: '' }],
});

describe('On Air Hub games', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('offers listed channels first, the game’s own before English and other ones', () => {
    vi.spyOn(PlaylistService, 'channels', 'get').mockReturnValue([
      channel('sport.pl', 'Sport PL'), channel('one.ca', 'Sport One CA'), channel('77', 'Alphas @ Bravos'),
    ]);
    const found = gameChannels(game([
      { id: 'sport.pl', name: 'x' }, { id: 'extra.us', name: 'Extra' }, { id: 'one.ca', name: 'x' }, { id: '77', name: 'x' }, { id: '77', name: 'again' },
    ]));
    expect(found.map(c => [c.name, c.index])).toEqual([['Alphas @ Bravos', 2], ['Sport One CA', 1], ['Sport PL', 0], ['Extra', -1]]);
    expect(found[3].channel.url).toBe('https://onairhub.io/live/user/pass/extra.us.m3u8');
  });

  it('is live from its start until it ends', () => {
    expect(isLiveGame(game([]), 999)).toBe(false);
    expect(isLiveGame(game([]), 1000)).toBe(true);
    expect(isLiveGame({ ...game([]), ended: true }, 2000)).toBe(false);
  });
});

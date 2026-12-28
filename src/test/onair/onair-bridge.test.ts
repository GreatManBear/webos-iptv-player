import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseOnAirProfile, guideTime, installOnAirBridge, loadOnAirGames, loadOnAirProfiles, loadOnAirReplays, reportOnAirPosition, resolveOnAirStream, sendOnAirFavorite } from '../../services/onair-bridge';

const BASE = 'http://onairhub.io';
let calls: string[] = [];
let user = 0;
let login = '';
let expired = false;

const copy = (id: number, hd: number, status = 1) => ({ id, hd, status, active: true });
const COPIES: Record<number, unknown[]> = {
  20: [copy(201, 1), copy(202, 2), copy(203, 3, 0)],
  21: [copy(211, 1), copy(212, 2)],
  22: [copy(221, 1), copy(222, 1)],
};
const channels = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, name: `Channel ${String(i + 1)}`, logo: `http://img.example/${String(i)}.png`, ...(COPIES[i + 1] ? { channels: COPIES[i + 1] } : {}) }));

function reply(path: string, init?: RequestInit): unknown {
  if (path === '/login') {
    const body = JSON.parse(String(init?.body)) as { password: string };
    return body.password === 'wrong' ? 401 : { data: { token: `token-${String(calls.length)}` } };
  }
  if (expired) { expired = false; return 401; }
  if (!new Headers(init?.headers).get('Authorization')?.startsWith('Bearer token-')) return 401;
  if (path === '/user') return { data: {} };
  if (path === '/info/livetv/categories') return { data: [{ id: 7, name: 'News', is_genre: false }, { id: 8, name: 'Canada', is_genre: true }] };
  let m = /^\/info\/livetv\/categories\/(\d+)\/(\d+)\/(\d+)$/.exec(path);
  if (m) return { data: (m[1] === '7' ? channels : channels.slice(0, 1)).slice(Number(m[2]), Number(m[2]) + Number(m[3])) };
  m = /^\/epg\/(.+)$/.exec(path);
  if (m) return m[1].split(',').map(id => ({ id, name: `Channel ${id}`, full: [
    { start: '20300101070000 +0000', stop: '20300101080000 +0000', title: 'Ended long ago', desc: '' },
    { start: '20300101100000 +0000', stop: '20300101110000 +0000', title: 'A & B', desc: '' },
    { start: '20300103100000 +0000', stop: '20300103110000 +0000', title: 'In two days', desc: '' },
  ] }));
  if (path === '/info/movies/categories/0/100') return { data: [{ id: 1, name: 'Drama' }] };
  if (path === '/info/movies/items/1/0/100') return { data: [{ infos: [{ meta: { imdb_id: 'tt1', title: 'Movie', poster: 'p' } }] }] };
  if (path === '/info/tvshows/tt2') return { data: [{ title: 'Show', meta_episodes: [[{ season: 1, episode: 2, title: 'Two', duration: 40 }]] }] };
  if (path === '/event/categories') return { data: [{ id: 1001, name: 'ALL SPORTS' }, { id: 1, name: 'Sport 1', logo_url: 'http://img.example/s1.png' }, { id: 2, name: 'Sport 2' }, { id: 3, name: 'Sport 3' }] };
  if (path === '/event/files/1/0/60') return { data: [{ id: 'a1', title: 'Alpha vs Bravo', duration: 155, event_date: '2026-01-02T00:00:00+00:00' }] };
  if (path === '/event/files/2/0/60') return { data: [{ id: 'b1', title: 'Final', duration: 90, event_date: '2026-01-03T00:00:00+00:00' }] };
  if (path === '/event/a1') return { data: [{ id: 'a1', title: 'Alpha vs Bravo', duration: 155, event_date: '2026-01-02T00:00:00+00:00', category: { name: 'Sport 1', logo_url: 'http://img.example/s1.png' } }] };
  if (path === '/profiles') return { data: [
    { profile_number: 1, name: 'Ana', avatar: 'https://img.example/default.png', new_avatar: { url: 'https://img.example/one two.png' } },
    { profile_number: 2, name: 'Ben', avatar: 'https://img.example/ben%20b.png' },
    { profile_number: 3, name: 'Cleo' },
  ] };
  if (path === '/info/sport-livetv/categories?offset=0&limit=50') return { data: [{ id: 1, name: 'Sport 1', show_score: true, events: [
    { id: 9, team_a: 'Alphas', team_b: 'Bravos', team_a_logo: 'https://img.example/a.png', team_a_score: 0, team_b_score: 3, venue_name: 'Arena', venue_logo: 'https://img.example/v.png',
      started_at: 1767350000, is_ended: false, available_on_epg_ids: [{ name: 'Extra', epgId: 'x.us' }, { name: 'Broken' }] },
    { id: 10 },
  ] }] };
  if (path === '/play/event/a1') return { data: { secure_link: 'https://cdn.example/a1.m3u8' } };
  if (path === '/play/livetv.epg/5.m3u8') return { data: { secure_link: 'https://cdn.example/5.m3u8?sig=1' } };
  if (path === '/play/livetv/202.m3u8') return { data: { secure_link: 'https://cdn.example/sharp.m3u8' } };
  m = /^\/play\/livetv\.epg\/(2[0-2])\.m3u8$/.exec(path);
  if (m) return { data: { secure_link: `https://cdn.example/${m[1]}.m3u8` } };
  if (init?.method === 'PUT') return {};
  if (path === '/play/tvshow/tt2/1/2') return { data: { secure_link: 'https://cdn.example/e.m3u8' } };
  return 404;
}

const scope = {
  fetch: vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (!url.startsWith('https://easy-play.cc/api')) return Promise.resolve(new Response('outside'));
    const body = reply(url.slice('https://easy-play.cc/api'.length), init);
    return Promise.resolve(typeof body === 'number' ? new Response('{}', { status: body }) : new Response(JSON.stringify(body)));
  }) as unknown as typeof fetch,
};
installOnAirBridge(scope);

const get = async (query: string): Promise<any> =>
  (await scope.fetch(`${BASE}/player_api.php?username=${login}&password=pass&${query}`)).json();
const media = (kind: string, id: string): string => `${BASE}/${kind}/${login}/pass/${id}.m3u8`;

describe('On Air Hub bridge', () => {
  beforeEach(() => { calls = []; login = `user${String(user++)}`; expired = false; });

  it('leaves other hosts alone', async () => {
    expect(await (await scope.fetch('http://panel.example/player_api.php')).text()).toBe('outside');
    expect(await resolveOnAirStream('http://panel.example/live/u/p/1.m3u8')).toBe('http://panel.example/live/u/p/1.m3u8');
  });

  it('answers for the web player address as well', async () => {
    const response = await scope.fetch(`https://oahwp.io/player_api.php?username=${login}&password=pass`);
    expect((await response.json()).user_info.auth).toBe(1);
    expect(await resolveOnAirStream(`https://oahwp.io/live/${login}/pass/5.ts`)).toBe('https://cdn.example/5.m3u8?sig=1');
  });

  it('reports a good and a refused login', async () => {
    expect((await get('')).user_info.auth).toBe(1);
    const refused = await scope.fetch(`${BASE}/player_api.php?username=${login}&password=wrong`);
    expect((await refused.json()).user_info.auth).toBe(0);
  });

  it('pages channels, merges categories, and signs in once', async () => {
    const streams = await get('action=get_live_streams');
    expect(streams).toHaveLength(130);
    expect(streams[0]).toMatchObject({ stream_id: '1', category_ids: ['7', '8'] });
    expect(calls.filter(c => c.endsWith('/login'))).toHaveLength(1);
  });

  it('writes a playlist and a guide with matching ids', async () => {
    const login2 = `username=${login}&password=pass`;
    const m3u = await (await scope.fetch(`${BASE}/get.php?${login2}`)).text();
    expect(m3u).toContain('tvg-id="5" tvg-logo="http://img.example/4.png" group-title="News",Channel 5\n' + media('live', '5'));
    // A week for every channel does not fit on a TV: only the hours around now.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2030, 0, 1, 11, 30));
    const xml = await (await scope.fetch(`${BASE}/xmltv.php?${login2}`)).text();
    clock.mockRestore();
    expect(xml).not.toContain('Ended long ago');
    expect(xml).not.toContain('In two days');
    expect(xml).toContain('<programme start="20300101100000 +0000" stop="20300101110000 +0000" channel="5"><title>A &amp; B</title>');
    expect(calls.filter(c => c.includes('/epg/'))).toHaveLength(3);
  });

  it('maps movies and episodes', async () => {
    expect((await get('action=get_vod_streams'))[0]).toMatchObject({ stream_id: 'tt1', name: 'Movie', category_ids: ['1'] });
    const series = await get('action=get_series_info&series_id=tt2');
    expect(series.episodes['1'][0]).toMatchObject({ id: 'tt2~1~2', episode_num: 2, info: { duration_secs: 2400 } });
  });

  it('resolves signed links and renews an expired session', async () => {
    expect(await resolveOnAirStream(media('live', '5'))).toBe('https://cdn.example/5.m3u8?sig=1');
    expired = true;
    expect(await resolveOnAirStream(media('series', 'tt2~1~2'))).toBe('https://cdn.example/e.m3u8');
    expect(calls.filter(c => c.endsWith('/login'))).toHaveLength(2);
  });

  it('plays the sharpest running copy of a channel, or the usual one when it is gone', async () => {
    await get('action=get_live_streams');
    expect(await resolveOnAirStream(media('live', '20'))).toBe('https://cdn.example/sharp.m3u8');
    expect(await resolveOnAirStream(media('live', '21'))).toBe('https://cdn.example/21.m3u8');
    expect(calls.some(c => c.endsWith('/play/livetv/212.m3u8'))).toBe(true);
    calls = [];
    expect(await resolveOnAirStream(media('live', '22'))).toBe('https://cdn.example/22.m3u8');
    expect(calls.filter(c => c.includes('/play/'))).toHaveLength(1);
  });

  it('learns the copies by itself when the channel list is an older saved one', async () => {
    expect(await resolveOnAirStream(media('live', '20'))).toBe('https://cdn.example/20.m3u8');
    await vi.waitFor(async () => {
      expect(await resolveOnAirStream(media('live', '20'))).toBe('https://cdn.example/sharp.m3u8');
    });
  });

  it('shows sports replays as movies, newest first, and leaves out a sport that fails', async () => {
    const categories = await get('action=get_vod_categories');
    expect(categories.map((c: { category_name: string }) => c.category_name)).toEqual(['Drama', 'Sports', 'Sports: Sport 1', 'Sports: Sport 2']);
    const [, all, first] = categories;
    expect((await get(`action=get_vod_streams&category_id=${all.category_id}`)).map((t: { name: string }) => t.name)).toEqual(['Final', 'Alpha vs Bravo']);
    expect(await get(`action=get_vod_streams&category_id=${first.category_id}`))
      .toMatchObject([{ stream_id: 'ev~a1', name: 'Alpha vs Bravo', stream_icon: 'http://img.example/s1.png#logo', year: '2026' }]);
    expect(calls.filter(c => c.includes('/event/files/1/'))).toHaveLength(1);
    expect(await get('action=get_vod_info&vod_id=ev~a1')).toMatchObject({
      info: { duration_secs: 9300, genre: 'Sport 1', releasedate: '2026-01-02' }, movie_data: { stream_id: 'ev~a1', name: 'Alpha vs Bravo' },
    });
    expect(await resolveOnAirStream(media('movie', 'ev~a1'))).toBe('https://cdn.example/a1.m3u8');
    await chooseOnAirProfile({ username: login, password: 'pass' }, 2);
    await reportOnAirPosition(media('movie', 'ev~a1'), 60, 9300);
    await sendOnAirFavorite({ username: login, password: 'pass' }, 'vod', 'ev~a1', true);
    expect(calls.some(c => c.endsWith('/event/history/position/a1/60'))).toBe(true);
    expect(calls.some(c => c.includes('/favorite/'))).toBe(false);
  });

  it('lists the replays by sport, all of them first', async () => {
    const sports = await loadOnAirReplays({ username: login, password: 'pass' });
    expect(sports.map(s => [s.id, s.name, s.replays.map(r => r.name)])).toEqual([
      ['', '', ['Final', 'Alpha vs Bravo']], ['sport~1', 'Sport 1', ['Alpha vs Bravo']], ['sport~2', 'Sport 2', ['Final']],
    ]);
    expect(sports[1].replays[0]).toMatchObject({ id: 'ev~a1', logo: 'http://img.example/s1.png#logo', at: Date.UTC(2026, 0, 2) });
  });

  it('lists the games with scores and channels', async () => {
    const [sport] = await loadOnAirGames({ username: login, password: 'pass' });
    expect(sport.games).toHaveLength(1);
    expect(sport.games[0]).toMatchObject({
      id: '9', venue: 'Arena', picture: 'https://img.example/v.png', startsAt: 1767350000000, ended: false,
      teams: [{ name: 'Alphas', logo: 'https://img.example/a.png#logo', score: '0' }, { name: 'Bravos', logo: '', score: '3' }],
      channels: [{ id: 'x.us', name: 'Extra' }],
    });
  });

  it('gives each profile its own photo, else the standard one', async () => {
    expect(await loadOnAirProfiles({ username: login, password: 'pass' })).toEqual([
      { number: 1, name: 'Ana', photo: 'https://img.example/one%20two.png' },
      { number: 2, name: 'Ben', photo: 'https://img.example/ben%20b.png' },
      { number: 3, name: 'Cleo' },
    ]);
  });

  it('saves the place in movies and episodes, not live channels', async () => {
    await reportOnAirPosition(media('movie', 'tt1'), 61.4, 6000);
    expect(calls).toEqual([]);
    await chooseOnAirProfile({ username: login, password: 'pass' }, 2);
    await reportOnAirPosition(media('movie', 'tt1'), 61.4, 6000);
    await reportOnAirPosition(media('series', 'tt2~1~2'), 2300, 2400);
    await reportOnAirPosition(media('live', '5'), 100, 0);
    expect(calls.filter(c => c.includes('/history/')).map(c => c.split('/history/')[1]))
      .toEqual(['movie/position/tt1/61', 'tvshow/position/tt2/1/2/2300/1']);
  });

  it('reads guide times with and without an offset', () => {
    expect(guideTime('20300101100000 +0100')).toBe(Date.UTC(2030, 0, 1, 9) / 1000);
    expect(guideTime('20300101100000')).toBe(new Date(2030, 0, 1, 10).getTime() / 1000);
    expect(guideTime('soon')).toBe(0);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptListAccounts, installListCatalog, listStreamUrl } from '../../services/list-catalog';

const HOST = 'https://starlite.best';
let calls: string[] = [];
let user = 0;
let login = '';

const entry = (id: string, type: string, name: string): string => `#EXTINF:-1 tvg-id="${id}" tvg-name="${id}" tvg-type="${type}" group-title="G" ,${name}\nhttps://x.example/${id}\n`;
const movies = '#EXTM3U\n' + entry('tt1', 'movies', 'Old Film (1994)') + entry('tt2', 'movies', 'New, Film (2026)') + entry('tt3', 'movies', 'Last Year (2025)');
const shows = '#EXTM3U\n' + entry('tt9', 'tvshows', 'A Show (2026) S01 E02') + entry('tt9', 'tvshows', 'A Show (2026) S01 E01');
const older = '#EXTM3U\n' + entry('tt9', 'tvshows', 'A Show (2026) S02 E01') + entry('tt8', 'tvshows', 'Old Show (2008) S01 E01');

const scope = {
  fetch: vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const body = url.endsWith('/m3u8/movies') ? (url.includes('/wrong/') ? '\u0000ftypisom' : movies)
      : url.endsWith('/tvshows/1') ? shows : url.endsWith('/tvshows/2') ? older : url.includes('/tvshows/') ? '#EXTM3U\n'
        : url.endsWith('/meta/series/tt9.json') ? JSON.stringify({ meta: { description: 'Plot', runtime: '45 min', videos: [{ season: 1, episode: 1, name: 'Pilot', overview: 'Start' }] } })
          : url.endsWith('/m3u8/livetv') ? '#EXTM3U\nlive' : 'outside';
    return Promise.resolve(new Response(body));
  }) as unknown as typeof fetch,
};
installListCatalog(scope);
const get = async (query: string, password = 'pass'): Promise<any> =>
  (await scope.fetch(`${HOST}/player_api.php?username=${login}&password=${password}&${query}`)).json();

describe('list catalog', () => {
  beforeEach(() => { calls = []; login = `user${String(user++)}`; });

  it('puts the newest year first as New releases', async () => {
    expect((await get('action=get_vod_categories')).map((c: any) => c.category_name)).toEqual(['New releases', '2025', '1990s']);
    const fresh = await get('action=get_vod_streams&category_id=new');
    expect(fresh).toEqual([expect.objectContaining({ stream_id: 'tt2', name: 'New, Film', year: '2026', stream_icon: 'https://images.metahub.space/poster/medium/tt2/img' })]);
    expect(await get('action=get_vod_streams')).toHaveLength(3);
    expect(calls.filter(url => url.endsWith('/m3u8/movies'))).toHaveLength(1);
  });

  it('joins a show from several lists and names its episodes', async () => {
    expect((await get('action=get_series')).map((s: any) => s.name)).toEqual(['A Show', 'Old Show']);
    const show = await get('action=get_series_info&series_id=tt9');
    expect(show.info).toMatchObject({ plot: 'Plot', duration_secs: 2700 });
    expect(show.episodes['1'].map((e: any) => [e.id, e.title])).toEqual([['tt9~1~1', 'Pilot'], ['tt9~1~2', '']]);
    expect(show.episodes['2']).toHaveLength(1);
  });

  it('reports a refused login', async () => {
    expect((await get('')).user_info.auth).toBe(1);
    expect((await get('', 'wrong')).user_info.auth).toBe(0);
  });

  it('serves the live list and leaves other requests alone', async () => {
    expect((await scope.fetch(`${HOST}/player_api.php?username=u&password=p&action=get_live_streams`)).status).toBe(404);
    expect(await (await scope.fetch(`${HOST}/get.php?username=u&password=p&type=m3u_plus`)).text()).toContain('live');
    await scope.fetch(`${HOST}/api/stream/u/p/movie/tt1`);
    expect(calls[calls.length - 1]).toBe(`${HOST}/api/stream/u/p/movie/tt1`);
    expect(await (await scope.fetch('https://other.example/player_api.php')).text()).toBe('outside');
  });

  it('finds the address behind each kind of stream', () => {
    expect(listStreamUrl(`${HOST}/movie/u/p/tt1.m3u8`)).toBe(`${HOST}/api/stream/u/p/movie/tt1`);
    expect(listStreamUrl(`${HOST}/series/u/p/tt9~1~2.m3u8`)).toBe(`${HOST}/api/stream/u/p/tvshow/tt9/1/2`);
    expect(listStreamUrl(`${HOST}/live/u/p/a.b.us.ts`)).toBe(`${HOST}/api/stream/u/p/livetv.epg/a.b.us.m3u8`);
    expect(listStreamUrl('https://other.example/movie/u/p/1.m3u8')).toBe('https://other.example/movie/u/p/1.m3u8');
  });

  it('turns a saved live list into an account and drops its extra guide', () => {
    const guide = 'https://storage.onairhub.io/eee/files/utc.xml.gz';
    const lists = [{ id: 'a', name: 'Hub', url: `${HOST}/api/list/u/p/m3u8/livetv`, source: 'url' as const }, { id: 'b', name: 'B', url: 'https://b.example/x.m3u' }];
    const adopted = adoptListAccounts(lists, [{ url: guide, playlistIds: ['a'] }, { url: 'https://b.example/g.xml', playlistIds: [] }]);
    expect(adopted?.playlists).toEqual([
      { id: 'a', name: 'Hub', url: HOST, source: 'xtream', xtream: { username: 'u', password: 'p', liveOutput: 'm3u8' } }, lists[1],
    ]);
    expect(adopted?.account).toBe('a');
    expect(adopted?.guides).toEqual([{ url: 'https://b.example/g.xml', playlistIds: [] }]);
    expect(adoptListAccounts(adopted!.playlists, [])).toBeNull();
  });
});

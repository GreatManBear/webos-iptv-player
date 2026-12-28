// A provider can publish its movies and shows only as M3U lists whose entries
// carry IMDb ids. This answers the Xtream requests of such an account from
// those lists, so the Movies and Series views work without an Xtream server.
// Posters and descriptions come from a public catalog, asked by IMDb id only.
import type { ManualEpgSource, PlaylistEntry } from '../types';

const ORIGIN = 'https://starlite.best';
const HOST = /^https?:\/\/(?:www\.)?starlite\.best(?::\d+)?\//i;
const LIST = /^https?:\/\/(?:www\.)?starlite\.best\/api\/list\/([^/?#]+)\/([^/?#]+)(?:\/m3u8(?:\/livetv)?)?\/?$/i;
const GUIDE = 'https://storage.onairhub.io/eee/files/utc.xml.gz';
const POSTERS = 'https://images.metahub.space/poster/medium/';
const DETAILS = 'https://v3-cinemeta.strem.io/meta/';
// The provider splits its shows over this many lists, newest first.
const SHOW_LISTS = 10;
const LIST_LIFE_MS = 30 * 60 * 1000;
const DETAILS_TIMEOUT_MS = 6000;

type Row = Record<string, unknown>;
interface Login { username: string; password: string }
export interface ListTitle { id: string; name: string; year: number; episodes: { season: number; episode: number }[] }

let baseFetch: typeof fetch = (input, init) => fetch(input, init);

const row = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {});
const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const words = (v: unknown): string => (Array.isArray(v) ? v.map(str).filter(Boolean).join(', ') : str(v));

// ---- lists -----------------------------------------------------------------

/** Titles in list order. An episode's name ends in `S01 E02`; its show is one title. */
export function parseTitles(text: string, into = new Map<string, ListTitle>()): Map<string, ListTitle> {
  const entry = /#EXTINF:[^\r\n]*?tvg-id="([^"]+)"[^\r\n]*",?([^"\r\n]*)/g;
  for (let m = entry.exec(text); m; m = entry.exec(text)) {
    const label = m[2].replace(/^[\s,]+/, '').trim();
    const episode = /\s+S(\d+)\s*E(\d+)\s*$/i.exec(label);
    const full = episode ? label.slice(0, episode.index) : label;
    const year = /\s*\((\d{4})\)\s*$/.exec(full);
    let title = into.get(m[1]);
    if (!title) {
      title = { id: m[1], name: (year ? full.slice(0, year.index) : full) || m[1], year: year ? Number(year[1]) : 0, episodes: [] };
      into.set(m[1], title);
    }
    if (episode) title.episodes.push({ season: Number(episode[1]), episode: Number(episode[2]) });
  }
  return into;
}

class ListError extends Error {
  constructor(public readonly status: number) { super(`List HTTP ${String(status)}`); }
}

async function readList(login: Login, path: string, signal?: AbortSignal | null): Promise<string> {
  const url = `${ORIGIN}/api/list/${encodeURIComponent(login.username)}/${encodeURIComponent(login.password)}/m3u8/${path}`;
  const response = await baseFetch(url, signal ? { signal } : undefined);
  if (!response.ok) throw new ListError(response.status);
  const text = await response.text();
  // A refused login answers with a short video.
  if (text.slice(0, 16).indexOf('#EXTM3U') < 0) throw new ListError(401);
  return text;
}

const lists = new Map<string, { at: number; titles: Promise<ListTitle[]> }>();

// Views ask for one category at a time; they share one download.
function titlesOf(login: Login, kind: 'movie' | 'series'): Promise<ListTitle[]> {
  const key = `${kind}\n${login.username}\n${login.password}`;
  const known = lists.get(key);
  if (known && Date.now() - known.at < LIST_LIFE_MS) return known.titles;
  const titles = (async () => {
    if (kind === 'movie') return Array.from(parseTitles(await readList(login, 'movies')).values());
    const texts = await Promise.all(Array.from({ length: SHOW_LISTS }, (_, i) =>
      readList(login, `tvshows/${String(i + 1)}`).catch((error: unknown) => {
        if (!i) throw error;
        return ''; // the newest shows still come up without an older list
      })));
    const all = new Map<string, ListTitle>();
    for (const text of texts) parseTitles(text, all);
    return Array.from(all.values());
  })();
  lists.set(key, { at: Date.now(), titles });
  titles.catch(() => { lists.delete(key); });
  return titles;
}

// ---- categories ------------------------------------------------------------

const RECENT_YEARS = 5;

function newestYear(titles: ListTitle[]): number {
  return titles.reduce((newest, t) => Math.max(newest, t.year), 0);
}

function categoryOf(title: ListTitle, newest: number): { id: string; name: string } {
  if (!title.year) return { id: 'other', name: 'Other' };
  if (title.year === newest) return { id: 'new', name: 'New releases' };
  if (newest - title.year < RECENT_YEARS) return { id: `y${String(title.year)}`, name: String(title.year) };
  const decade = Math.floor(title.year / 10) * 10;
  return { id: `d${String(decade)}`, name: `${String(decade)}s` };
}

function categories(titles: ListTitle[]): Row[] {
  const newest = newestYear(titles);
  const found = new Map<string, { name: string; year: number }>();
  for (const title of titles) {
    const { id, name } = categoryOf(title, newest);
    const known = found.get(id);
    if (!known) found.set(id, { name, year: title.year });
    else known.year = Math.max(known.year, title.year);
  }
  return Array.from(found.entries()).sort((a, b) => b[1].year - a[1].year)
    .map(([id, c]) => ({ category_id: id, category_name: c.name, parent_id: 0 }));
}

function poster(id: string): string {
  return /^tt\d+$/.test(id) ? `${POSTERS}${id}/img` : '';
}

function catalog(titles: ListTitle[], kind: 'movie' | 'series', wanted: string | null): Row[] {
  const newest = newestYear(titles);
  const result: Row[] = [];
  for (const title of titles) {
    const category = categoryOf(title, newest).id;
    if (wanted && wanted !== category) continue;
    const common = { name: title.name, year: title.year ? String(title.year) : '', category_id: category };
    result.push(kind === 'movie'
      ? { ...common, stream_id: title.id, stream_icon: poster(title.id), container_extension: 'm3u8' }
      : { ...common, series_id: title.id, cover: poster(title.id) });
  }
  return result;
}

// ---- details ---------------------------------------------------------------

/** Best effort: a title without details still plays. */
async function details(kind: 'movie' | 'series', id: string): Promise<Row> {
  if (!/^tt\d+$/.test(id)) return {};
  const stop = new AbortController();
  const timer = setTimeout(() => { stop.abort(); }, DETAILS_TIMEOUT_MS);
  try {
    const response = await baseFetch(`${DETAILS}${kind}/${id}.json`, { signal: stop.signal });
    return response.ok ? row(row(await response.json()).meta) : {};
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}

function info(title: ListTitle, meta: Row): Row {
  const minutes = parseInt(str(meta.runtime), 10) || 0;
  return {
    name: title.name,
    plot: str(meta.description),
    cast: words(meta.cast),
    director: words(meta.director),
    genre: words(meta.genres ?? meta.genre),
    releasedate: str(meta.released).slice(0, 10),
    year: title.year ? String(title.year) : '',
    rating: str(meta.imdbRating),
    duration_secs: minutes * 60,
    episode_run_time: minutes,
    movie_image: poster(title.id),
    cover: poster(title.id),
    backdrop_path: str(meta.background),
    imdb_id: title.id,
  };
}

async function titleById(login: Login, kind: 'movie' | 'series', id: string): Promise<ListTitle> {
  return (await titlesOf(login, kind)).find(t => t.id === id) ?? { id, name: id, year: 0, episodes: [] };
}

async function movieInfo(login: Login, id: string): Promise<Row> {
  const [title, meta] = await Promise.all([titleById(login, 'movie', id), details('movie', id)]);
  return { info: info(title, meta), movie_data: { stream_id: id, name: title.name, container_extension: 'm3u8' } };
}

async function seriesInfo(login: Login, id: string): Promise<Row> {
  const [title, meta] = await Promise.all([titleById(login, 'series', id), details('series', id)]);
  const known = new Map<string, Row>();
  for (const video of Array.isArray(meta.videos) ? meta.videos as unknown[] : []) {
    const v = row(video);
    known.set(`${str(v.season)}~${str(v.episode ?? v.number)}`, v);
  }
  const episodes: Record<string, Row[]> = {};
  const sorted = title.episodes.slice().sort((a, b) => a.season - b.season || a.episode - b.episode);
  for (const { season, episode } of sorted) {
    const v = known.get(`${String(season)}~${String(episode)}`) ?? {};
    (episodes[season] = episodes[season] ?? []).push({
      id: `${id}~${String(season)}~${String(episode)}`, title: str(v.name ?? v.title), season, episode_num: episode,
      container_extension: 'm3u8',
      info: { plot: str(v.overview ?? v.description), movie_image: str(v.thumbnail) },
    });
  }
  return { info: info(title, meta), episodes };
}

// ---- the Xtream side -------------------------------------------------------

async function accountInfo(login: Login): Promise<Row> {
  let auth = 1;
  try {
    await titlesOf(login, 'movie');
  } catch (error) {
    if (!(error instanceof ListError) || error.status < 400 || error.status >= 500 || error.status === 429) throw error;
    auth = 0;
  }
  const now = new Date();
  return {
    user_info: { auth, status: auth ? 'Active' : '', exp_date: null, max_connections: 0, active_cons: 0, allowed_output_formats: ['m3u8'] },
    server_info: { timestamp_now: Math.floor(now.getTime() / 1000), time_now: now.toISOString().slice(0, 19).replace('T', ' '), timezone: 'UTC' },
  };
}

async function playerApi(login: Login, query: URLSearchParams): Promise<unknown> {
  const category = query.get('category_id');
  switch (query.get('action')) {
    case null: return accountInfo(login);
    case 'get_vod_categories': return categories(await titlesOf(login, 'movie'));
    case 'get_series_categories': return categories(await titlesOf(login, 'series'));
    case 'get_vod_streams': return catalog(await titlesOf(login, 'movie'), 'movie', category);
    case 'get_series': return catalog(await titlesOf(login, 'series'), 'series', category);
    case 'get_vod_info': return movieInfo(login, query.get('vod_id') ?? '');
    case 'get_series_info': return seriesInfo(login, query.get('series_id') ?? '');
    // An empty answer would hide every channel: only the playlist has them.
    case 'get_live_streams': throw new ListError(404);
    default: return [];
  }
}

async function answer(url: string, init?: RequestInit): Promise<Response> {
  const parsed = new URL(url);
  const login = { username: parsed.searchParams.get('username') ?? '', password: parsed.searchParams.get('password') ?? '' };
  switch (parsed.pathname) {
    case '/player_api.php':
      try {
        return new Response(JSON.stringify(await playerApi(login, parsed.searchParams)), { headers: { 'Content-Type': 'application/json' } });
      } catch (error) {
        if (error instanceof ListError) return new Response('', { status: error.status >= 400 ? error.status : 502 });
        throw error;
      }
    case '/get.php':
      return baseFetch(`${ORIGIN}/api/list/${encodeURIComponent(login.username)}/${encodeURIComponent(login.password)}/m3u8/livetv`, init);
    case '/xmltv.php': return baseFetch(GUIDE, init);
    default: return baseFetch(listStreamUrl(url), init);
  }
}

/** The provider's own address behind a movie or episode URL; any other comes back as is. */
export function listStreamUrl(url: string): string {
  const m = HOST.test(url) ? /^https?:\/\/[^/]+\/(live|movie|series)\/([^/]+)\/([^/]+)\/([^/?#]+?)(?:\.(?:ts|m3u8))?(?:[?#].*)?$/i.exec(url) : null;
  if (!m) return url;
  const base = `${ORIGIN}/api/stream/${m[2]}/${m[3]}`;
  const id = decodeURIComponent(m[4]);
  if (m[1] === 'live') return `${base}/livetv.epg/${encodeURIComponent(id)}.m3u8`;
  if (m[1] === 'movie') return `${base}/movie/${encodeURIComponent(id)}`;
  return `${base}/tvshow/${id.split('~').map(encodeURIComponent).join('/')}`;
}

/** Installed once per thread, before any request. */
export function installListCatalog(scope: { fetch: typeof fetch } = self): void {
  baseFetch = scope.fetch.bind(scope);
  const next = baseFetch;
  scope.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return HOST.test(url) && !/^https?:\/\/[^/]+\/api\//i.test(url) ? answer(url, init) : next(input, init);
  };
}

/** The people sharing this login: one account entry each, so what they watch
 *  and save stays apart. */
export function listProfiles(playlists: PlaylistEntry[], account: PlaylistEntry | null): PlaylistEntry[] {
  if (!account?.xtream || !HOST.test(`${account.url}/`)) return [];
  const { username } = account.xtream;
  return playlists.filter(p => p.enabled !== false && p.source === 'xtream'
    && HOST.test(`${p.url}/`) && p.xtream?.username === username);
}

/** Turns a saved live list of this provider into an account, so its movies and
 *  shows come up too. Its id stays, and with it favorites and settings. */
export function adoptListAccounts(
  playlists: PlaylistEntry[],
  guides: ManualEpgSource[],
): { playlists: PlaylistEntry[]; guides: ManualEpgSource[]; account: string } | null {
  const adopted: string[] = [];
  const next = playlists.map((entry) => {
    const m = entry.source === undefined || entry.source === 'url' ? LIST.exec(entry.url) : null;
    if (!m) return entry;
    adopted.push(entry.id);
    return {
      ...entry, url: ORIGIN, source: 'xtream' as const,
      xtream: { username: decodeURIComponent(m[1]), password: decodeURIComponent(m[2]), liveOutput: 'm3u8' as const },
    };
  });
  if (!adopted.length) return null;
  // The account brings this guide itself; loading it twice would cost the TV dearly.
  const kept = guides.filter(g => g.url !== GUIDE || !g.playlistIds.length || g.playlistIds.some(id => adopted.indexOf(id) < 0));
  return { playlists: next, guides: kept, account: adopted[0] };
}

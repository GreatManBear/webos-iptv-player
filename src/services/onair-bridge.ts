// On Air Hub speaks its own JSON API, not Xtream. This bridge answers the Xtream
// requests of an account whose server is onairhub.io or oahwp.io from that API, so every
// view, cache, and search path above it stays unchanged. It wraps fetch() in the
// page and in the worker; `resolveOnAirStream` swaps a media URL at play time,
// because the provider signs a fresh link for each playback.

import { LOGO_MARK } from './poster-shrink';

const API = 'https://easy-play.cc/api';
const HOST = /^https?:\/\/(?:www\.)?(?:onairhub|oahwp)\.io(?::\d+)?\//i;
const PAGE = 100;
const MAX_PAGES = 400;
const CONCURRENCY = 6;
const LIVE_PAGE = 200;
// One load asks for the channels as a catalog, a playlist, and a guide.
const LIVE_LIFE_MS = 2 * 60 * 1000;
const GUIDE_CHUNK = 50;
// The server answers a week for every channel: about 600,000 programs, more than
// a TV can hold or keep. A guide of these hours fits, so it is saved and the next
// start reads it from the TV.
const GUIDE_PAST_S = 2 * 60 * 60;
const GUIDE_AHEAD_S = 24 * 60 * 60;
const TOKEN_DB = 'onair-bridge';

type Row = Record<string, unknown>;
interface Login { username: string; password: string }
export type OnAirLogin = Login;

const nativeFetch: typeof fetch = (input, init) => baseFetch(input, init);
let baseFetch: typeof fetch = (input, init) => fetch(input, init);

export function isOnAirUrl(url: string): boolean {
  return HOST.test(url);
}

const str = (v: unknown): string => (v === null || v === undefined || typeof v === 'object' ? '' : String(v));
const row = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {});
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(x => !!x && typeof x === 'object') as Row[] : []);
/** Endpoints answer either the list itself or `{ data: list }`. */
const list = (v: unknown): Row[] => (Array.isArray(v) ? rows(v) : rows(row(v).data));

function pick(source: Row, ...keys: string[]): string {
  for (const key of keys) {
    const text = str(source[key]).trim();
    if (text) return text;
  }
  return '';
}

function names(v: unknown): string {
  if (!Array.isArray(v)) return str(v);
  return v.map(x => (typeof x === 'object' ? pick(row(x), 'name', 'title') : str(x))).filter(Boolean).join(', ');
}

// ---- session ---------------------------------------------------------------

// The page and the worker each run a bridge; the shared token keeps them to one
// sign-in, as providers may count each one as a device.
function tokenStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    const open = indexedDB.open(TOKEN_DB, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore('tokens'); };
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const request = run(db.transaction('tokens', mode).objectStore('tokens'));
        request.onsuccess = () => { db.close(); resolve(request.result); };
        request.onerror = () => { db.close(); resolve(null); };
      } catch {
        db.close();
        resolve(null);
      }
    };
  });
}

const memoryTokens = new Map<string, string>();
const signIns = new Map<string, Promise<string>>();

class OnAirError extends Error {
  constructor(public readonly status: number) {
    super(`On Air Hub HTTP ${String(status)}`);
  }
}

function sessionKey(login: Login): string {
  // The password itself never becomes a key; a changed one only needs a new key.
  let hash = 5381;
  for (let i = 0; i < login.password.length; i++) hash = ((hash * 33) ^ login.password.charCodeAt(i)) >>> 0;
  return `${login.username}#${hash.toString(36)}`;
}

/** A random id per installation, so sign-ins from this TV count as one device. */
async function deviceId(): Promise<string> {
  const saved = await tokenStore<unknown>('readonly', store => store.get('device') as IDBRequest<unknown>);
  if (typeof saved === 'string' && saved) return saved;
  const bytes = Array.from(crypto.getRandomValues(new Uint8Array(16)));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.map(b => (b + 256).toString(16).slice(1)).join('');
  const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  await tokenStore('readwrite', store => store.put(id, 'device') as IDBRequest<unknown>);
  return id;
}

function signIn(login: Login): Promise<string> {
  const key = sessionKey(login);
  let pending = signIns.get(key);
  if (!pending) {
    pending = (async () => {
      // The service's sign-in for apps; the one under /webplayer serves its own site only.
      const response = await nativeFetch(`${API}/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json', Accept: 'application/json',
          'X-APK-NAME': 'com.lennylxx.iptv', 'X-DEVICE-NAME': 'webOS TV', 'X-DEVICE-MODEL': 'webOS', 'X-DEVICE-UUID': await deviceId(),
        },
        body: JSON.stringify(login),
      });
      if (!response.ok) throw new OnAirError(response.status);
      const token = str(row(row(await response.json()).data).token);
      if (!token) throw new OnAirError(401);
      memoryTokens.set(key, token);
      await tokenStore('readwrite', store => store.put(token, key) as IDBRequest<unknown>);
      return token;
    })();
    signIns.set(key, pending);
    const done = (): void => { signIns.delete(key); };
    pending.then(done, done);
  }
  return pending;
}

async function tokenFor(login: Login, rejected = ''): Promise<string> {
  const key = sessionKey(login);
  const known = memoryTokens.get(key);
  if (known && known !== rejected) return known;
  const saved = await tokenStore<unknown>('readonly', store => store.get(key) as IDBRequest<unknown>);
  if (typeof saved === 'string' && saved && saved !== rejected) {
    memoryTokens.set(key, saved);
    return saved;
  }
  return signIn(login);
}

// ---- profile ---------------------------------------------------------------

const profiles = new Map<string, number>();

/** The account's chosen profile number, or 0 before one is chosen. */
export async function chosenOnAirProfile(login: Login): Promise<number> {
  const known = profiles.get(login.username);
  if (known) return known;
  const saved = Number(await tokenStore<unknown>('readonly', store => store.get(`profile:${login.username}`) as IDBRequest<unknown>)) || 0;
  if (saved) profiles.set(login.username, saved);
  return saved;
}

export async function chooseOnAirProfile(login: Login, profile: number): Promise<void> {
  profiles.set(login.username, profile);
  await tokenStore('readwrite', store => store.put(profile, `profile:${login.username}`) as IDBRequest<unknown>);
}

/** Which profile an account's saved places on this TV belong to. */
export async function storedOnAirOwner(accountId: string): Promise<number> {
  return Number(await tokenStore<unknown>('readonly', store => store.get(`owner:${accountId}`) as IDBRequest<unknown>)) || 0;
}

export async function storeOnAirOwner(accountId: string, profile: number): Promise<void> {
  await tokenStore('readwrite', store => store.put(profile, `owner:${accountId}`) as IDBRequest<unknown>);
}

async function api(login: Login, path: string, signal?: AbortSignal | null, method = 'GET'): Promise<unknown> {
  let token = await tokenFor(login);
  const profile = await chosenOnAirProfile(login);
  for (let attempt = 0; ; attempt++) {
    const response = await nativeFetch(API + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(profile ? { 'X-API-PROFILE': String(profile) } : {}),
      },
      ...(signal ? { signal } : {}),
    });
    if (response.ok) return method === 'GET' ? response.json() : null;
    if (response.status !== 401 || attempt) throw new OnAirError(response.status);
    token = await tokenFor(login, token);
  }
}

// ---- helpers ---------------------------------------------------------------

async function eachLimited<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, lane));
}

/** Reads offset pages until a short one; a repeated first row means no paging. */
async function pages(load: (offset: number) => Promise<Row[]>, size = PAGE): Promise<Row[]> {
  const all: Row[] = [];
  let first = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await load(page * size);
    const head = batch.length ? JSON.stringify(batch[0]) : '';
    if (!batch.length || head === first) break;
    first = head;
    for (const item of batch) all.push(item);
    if (batch.length < size) break;
  }
  return all;
}

// ---- live ------------------------------------------------------------------

interface LiveCategory { id: string; name: string; genre: boolean }

async function liveCategories(login: Login, signal?: AbortSignal | null): Promise<LiveCategory[]> {
  return list(await api(login, '/info/livetv/categories', signal))
    .map(c => ({ id: str(c.id), name: pick(c, 'name', 'title'), genre: !!c.is_genre }))
    .filter(c => c.id);
}

interface LiveChannel { id: string; name: string; logo: string; categoryIds: string[] }

// A channel can have several copies. The service grades some (`hd`, higher is
// sharper) but its own pick is not always the sharpest. Only the ones it marks
// as running can be asked for by id.
const copiesKey = (login: Login): string => `copies:${sessionKey(login)}`;

function bestCopy(channel: Row): string {
  const running = rows(channel.channels).filter(copy => copy.active !== false && Number(copy.status) === 1 && str(copy.id));
  const grade = (copy: Row): number => Number(copy.hd) || 0;
  const best = running.reduce<Row | null>((top, copy) => (top && grade(top) >= grade(copy) ? top : copy), null);
  // All alike: the service's own pick is as good.
  return best && running.some(copy => grade(copy) < grade(best)) ? str(best.id) : '';
}

// The worker loads the list and the page plays, so the picks go through the
// shared store; memory serves where there is none.
const memoryCopies = new Map<string, Record<string, string>>();

async function saveCopies(login: Login, copies: Record<string, string>): Promise<void> {
  memoryCopies.set(copiesKey(login), copies);
  await tokenStore('readwrite', store => store.put(copies, copiesKey(login)) as IDBRequest<unknown>);
}

async function bestCopyOf(login: Login, id: string): Promise<string> {
  const saved = await tokenStore<unknown>('readonly', store => store.get(copiesKey(login)) as IDBRequest<unknown>);
  const copies = saved ?? memoryCopies.get(copiesKey(login));
  // A list kept from before the app stored picks: they are there for the next play.
  if (!copies) liveChannels(login).catch(() => undefined);
  return str(row(copies)[id]);
}

const liveLoads = new Map<string, { at: number; channels: Promise<LiveChannel[]> }>();

// A shared load carries no caller's signal: one that gives up must not fail the others.
function liveChannels(login: Login): Promise<LiveChannel[]> {
  const key = sessionKey(login);
  const known = liveLoads.get(key);
  if (known && Date.now() - known.at < LIVE_LIFE_MS) return known.channels;
  const channels = loadLiveChannels(login);
  liveLoads.set(key, { at: Date.now(), channels });
  channels.catch(() => { liveLoads.delete(key); });
  return channels;
}

async function loadLiveChannels(login: Login): Promise<LiveChannel[]> {
  const categories = await liveCategories(login);
  const perCategory = new Map<string, Row[]>();
  await eachLimited(categories, async (category) => {
    perCategory.set(category.id, await pages(async offset =>
      list(await api(login, `/info/livetv/categories/${category.id}/${String(offset)}/${String(LIVE_PAGE)}`)), LIVE_PAGE));
  });
  const channels = new Map<string, LiveChannel>();
  const copies: Record<string, string> = {};
  for (const category of categories) {
    for (const c of perCategory.get(category.id) ?? []) {
      const id = str(c.id);
      if (!id) continue;
      const known = channels.get(id);
      if (known) known.categoryIds.push(category.id);
      else channels.set(id, { id, name: pick(c, 'name', 'title'), logo: pick(c, 'logo', 'image'), categoryIds: [category.id] });
      const best = known ? '' : bestCopy(c);
      if (best) copies[id] = best;
    }
  }
  await saveCopies(login, copies);
  return Array.from(channels.values());
}

function m3uText(value: string): string {
  return value.replace(/[\r\n"]+/g, ' ').trim();
}

async function playlist(login: Login, base: string, signal?: AbortSignal | null): Promise<string> {
  const [categories, channels] = await Promise.all([liveCategories(login, signal), liveChannels(login)]);
  const groupNames = new Map(categories.map(c => [c.id, c.name]));
  const path = `${base}/live/${encodeURIComponent(login.username)}/${encodeURIComponent(login.password)}/`;
  return '#EXTM3U\n' + channels.map(c =>
    `#EXTINF:-1 tvg-id="${m3uText(c.id)}" tvg-logo="${m3uText(c.logo)}" group-title="${m3uText(groupNames.get(c.categoryIds[0]) ?? '')}",${m3uText(c.name)}\n`
    + `${path}${encodeURIComponent(c.id)}.m3u8\n`).join('');
}

// ---- guide -----------------------------------------------------------------

/** `YYYYMMDDHHMMSS`, read as local time like the provider's own player, unless
 *  the value carries its own offset. */
export function guideTime(value: unknown): number {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?/.exec(str(value).trim());
  if (!m) return 0;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (!m[7]) return Math.floor(new Date(y, mo - 1, d, h, mi, s).getTime() / 1000);
  const offset = (Number(m[8]) * 60 + Number(m[9])) * 60 * (m[7] === '-' ? -1 : 1);
  return Math.floor(Date.UTC(y, mo - 1, d, h, mi, s) / 1000) - offset;
}

interface GuideChannel { id: string; name: string; programs: { start: number; stop: number; title: string; desc: string }[] }

async function guide(login: Login, ids: string[], signal?: AbortSignal | null, from = 0, until = Infinity): Promise<GuideChannel[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += GUIDE_CHUNK) chunks.push(ids.slice(i, i + GUIDE_CHUNK));
  const result: GuideChannel[] = [];
  let failure: unknown = null;
  await eachLimited(chunks, async (chunk) => {
    try {
      for (const c of list(await api(login, `/epg/${chunk.map(encodeURIComponent).join(',')}`, signal))) {
        result.push({
          id: str(c.id),
          name: pick(c, 'name') || str(c.id),
          programs: rows(c.full).map(p => ({
            start: guideTime(p.start), stop: guideTime(p.stop), title: pick(p, 'title', 'name'), desc: pick(p, 'desc', 'description'),
          })).filter(p => p.start && p.stop > p.start && p.title && p.stop > from && p.start < until),
        });
      }
    } catch (error) {
      failure = error;
    }
  });
  if (!result.length && failure) throw failure;
  return result;
}

function xml(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function xmltvTime(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
}

async function xmltv(login: Login, signal?: AbortSignal | null): Promise<string> {
  const channels = await liveChannels(login);
  const now = Date.now() / 1000;
  const guides = await guide(login, channels.map(c => c.id), signal, now - GUIDE_PAST_S, now + GUIDE_AHEAD_S);
  return '<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n'
    + guides.map(g => `<channel id="${xml(g.id)}"><display-name>${xml(g.name)}</display-name></channel>\n`).join('')
    + guides.map(g => g.programs.map(p =>
      `<programme start="${xmltvTime(p.start)}" stop="${xmltvTime(p.stop)}" channel="${xml(g.id)}">`
      + `<title>${xml(p.title)}</title>${p.desc ? `<desc>${xml(p.desc)}</desc>` : ''}</programme>\n`).join('')).join('')
    + '</tv>\n';
}

function base64Text(value: string): string {
  return btoa(unescape(encodeURIComponent(value)));
}

async function shortGuide(login: Login, id: string, limit: number, signal?: AbortSignal | null): Promise<Row> {
  const now = Date.now() / 1000;
  const programs = (await guide(login, [id], signal)).reduce<GuideChannel['programs']>((all, g) => all.concat(g.programs), []);
  const shown = limit ? programs.filter(p => p.stop > now).slice(0, limit) : programs;
  return {
    epg_listings: shown.map(p => ({
      stream_id: id, title: base64Text(p.title), description: base64Text(p.desc),
      start_timestamp: String(p.start), stop_timestamp: String(p.stop), has_archive: 0,
    })),
  };
}

// ---- movies and series -----------------------------------------------------

type Kind = 'movies' | 'tvshow';

/** A title's fields sit either on the row or under `meta`. */
function titleOf(value: Row): Row {
  const meta = row(value.meta);
  return Object.keys(meta).length ? { ...value, ...meta } : value;
}

// ---- sports replays ---------------------------------------------------------

// Replays sit beside the movies, as categories and movies with marked ids.
const EVENT = 'ev~';
const SPORT = 'sport~';
const ALL_SPORTS = `${SPORT}all`;
const EVENTS_PER_SPORT = 60;
const EVENTS_LIFE_MS = 10 * 60 * 1000;

interface Sports { categories: Row[]; events: Map<string, Row[]> }
let sports: { user: string; at: number; found: Promise<Sports> } | null = null;

/** On Air Hub titles that are sports replays, not movies. */
export function isOnAirEvent(id: string): boolean {
  return id.startsWith(EVENT);
}

/** A sport's logo stands in for a poster. */
function sportArt(sport: Row): string {
  const logo = pick(sport, 'logo_url');
  return logo && logo + LOGO_MARK;
}

function eventRow(value: Row, categoryId: string, logo: string): Row {
  const date = pick(value, 'event_date');
  return {
    stream_id: EVENT + str(value.id), name: pick(value, 'title', 'name'), stream_icon: logo,
    container_extension: 'm3u8', category_id: categoryId, year: date.slice(0, 4), added: String(Date.parse(date) / 1000 || 0),
  };
}

async function loadSports(login: Login): Promise<Sports> {
  const found: Sports = { categories: [], events: new Map() };
  // "All sports" carries no sport per event; the sports' own lists are merged instead.
  const each = list(await api(login, '/event/categories')).filter(c => str(c.id) && !/^all sports$/i.test(pick(c, 'name')));
  await eachLimited(each, async (c) => {
    try {
      const id = SPORT + str(c.id);
      const events = list(await api(login, `/event/files/${encodeURIComponent(str(c.id))}/0/${String(EVENTS_PER_SPORT)}`));
      const shown = events.map(e => eventRow(e, id, sportArt(c))).filter(e => e.stream_id !== EVENT && e.name);
      if (shown.length) found.events.set(id, shown);
    } catch { /* The other sports still show. */ }
  });
  found.categories = each.filter(c => found.events.has(SPORT + str(c.id)))
    .map(c => ({ category_id: SPORT + str(c.id), category_name: `Sports: ${pick(c, 'name')}`, parent_id: 0 }));
  const all = Array.from(found.events.values()).reduce<Row[]>((merged, events) => merged.concat(events), [])
    .sort((a, b) => Number(b.added) - Number(a.added)).slice(0, EVENTS_PER_SPORT);
  if (all.length) {
    found.categories.unshift({ category_id: ALL_SPORTS, category_name: 'Sports', parent_id: 0 });
    found.events.set(ALL_SPORTS, all);
  }
  return found;
}

/** Never rejects: without its sports, the account still shows its movies. */
function sportsOf(login: Login): Promise<Sports> {
  if (!sports || sports.user !== login.username || Date.now() - sports.at > EVENTS_LIFE_MS) {
    const mine = { user: login.username, at: Date.now(), found: Promise.resolve<Sports>({ categories: [], events: new Map() }) };
    mine.found = loadSports(login).catch(() => {
      if (sports === mine) sports = null;
      return { categories: [], events: new Map<string, Row[]>() };
    });
    sports = mine;
  }
  return sports.found;
}

async function movieCategories(login: Login, signal?: AbortSignal | null): Promise<Row[]> {
  const [movies, { categories }] = await Promise.all([vodCategories(login, 'movies', signal), sportsOf(login)]);
  // They have a section of their own; here they stay for Search and All Categories.
  return movies.concat(categories);
}

export interface OnAirReplaySport {
  id: string;
  name: string;
  logo: string;
  replays: { id: string; name: string; logo: string; at: number }[];
}

/** The replays of all sports together, then each sport's, newest first. */
export async function loadOnAirReplays(login: Login): Promise<OnAirReplaySport[]> {
  const { categories, events } = await sportsOf(login);
  return categories.map((category) => {
    const id = str(category.category_id);
    const replays = (events.get(id) ?? []).map(e => ({
      id: str(e.stream_id), name: str(e.name), logo: str(e.stream_icon), at: Number(e.added) * 1000,
    }));
    const all = id === ALL_SPORTS;
    return { id: all ? '' : id, name: all ? '' : str(category.category_name).replace(/^Sports: /, ''), logo: all ? '' : replays[0].logo, replays };
  });
}

export interface OnAirGame {
  id: string;
  /** The event's own name; most only have teams. */
  name: string;
  venue: string;
  picture: string;
  teams: { name: string; logo: string; score: string }[];
  startsAt: number;
  ended: boolean;
  channels: { id: string; name: string }[];
}

function gameFrom(value: Row, showScore: boolean): OnAirGame {
  const logo = (key: string): string => {
    const url = pick(value, key);
    return url && url + LOGO_MARK;
  };
  const score = (key: string): string => (showScore ? str(value[key]) : '');
  return {
    id: str(value.id),
    name: pick(value, 'event_name'),
    venue: pick(value, 'venue_name'),
    picture: pick(value, 'venue_logo'),
    teams: [
      { name: pick(value, 'team_a'), logo: logo('team_a_logo'), score: score('team_a_score') },
      { name: pick(value, 'team_b'), logo: logo('team_b_logo'), score: score('team_b_score') },
    ].filter(team => team.name),
    startsAt: Number(value.started_at) * 1000 || 0,
    ended: !!value.is_ended,
    channels: rows(value.available_on_epg_ids).map(c => ({ id: str(c.epgId), name: pick(c, 'name') })).filter(c => c.id),
  };
}

/** The games on now and coming up, by sport. */
export async function loadOnAirGames(login: Login): Promise<{ id: string; name: string; games: OnAirGame[] }[]> {
  return list(await api(login, '/info/sport-livetv/categories?offset=0&limit=50')).map(sport => ({
    id: str(sport.id), name: pick(sport, 'name'),
    games: rows(sport.events).map(e => gameFrom(e, !!sport.show_score)).filter(g => g.id && (g.teams.length || g.name)),
  }));
}

async function eventInfo(login: Login, id: string, signal?: AbortSignal | null): Promise<Row> {
  const event = list(await api(login, `/event/${encodeURIComponent(id.slice(EVENT.length))}`, signal))[0] ?? {};
  const sport = row(event.category);
  return {
    info: { ...detailInfo(event), genre: pick(sport, 'name'), releasedate: pick(event, 'event_date').slice(0, 10), movie_image: sportArt(sport), cover: sportArt(sport) },
    movie_data: { stream_id: id, name: pick(event, 'title', 'name'), container_extension: 'm3u8' },
  };
}

// ---- catalog ---------------------------------------------------------------

async function vodCategories(login: Login, kind: Kind, signal?: AbortSignal | null): Promise<Row[]> {
  const found = kind === 'movies'
    ? await pages(async offset => list(await api(login, `/info/movies/categories/${String(offset)}/${String(PAGE)}`, signal)))
    : list(await api(login, '/info/tvshows/categories?offset=0&limit=500', signal))
      .filter(c => c.has_accessible_infos === undefined || !!c.has_accessible_infos);
  return found.filter(c => str(c.id))
    .map(c => ({ category_id: str(c.id), category_name: pick(c, 'name', 'title'), parent_id: 0 }));
}

function catalogRow(kind: Kind, value: Row, categoryId: string): Row {
  const t = titleOf(value);
  const id = pick(t, 'imdb_id', 'id');
  const poster = pick(t, 'poster', 'cover', 'image', 'poster_path');
  const common = {
    name: pick(t, 'title', 'name'),
    rating: pick(t, 'rating', 'imdb_rating'),
    category_id: categoryId,
    year: pick(t, 'year', 'released', 'release_date'),
    genre: names(t.genre ?? t.genres),
    backdrop_path: pick(t, 'fanart', 'backdrop', 'background'),
  };
  return kind === 'movies'
    ? { ...common, stream_id: id, stream_icon: poster, container_extension: 'm3u8' }
    : { ...common, series_id: id, cover: poster };
}

async function categoryTitles(login: Login, kind: Kind, id: string, signal?: AbortSignal | null): Promise<Row[]> {
  if (id.startsWith(SPORT)) return (await sportsOf(login)).events.get(id) ?? [];
  const found = await pages(async (offset) => {
    const answer = await api(login, `/info/${kind}/items/${id}/${String(offset)}/${String(PAGE)}`, signal);
    const data = row(answer).data;
    const groups = Array.isArray(answer) ? rows(answer) : Array.isArray(data) ? rows(data) : [row(data ?? answer)];
    return groups.reduce<Row[]>((all, group) =>
      all.concat(Array.isArray(group.infos) ? rows(group.infos) : pick(titleOf(group), 'imdb_id') ? [group] : []), []);
  });
  return found.map(t => catalogRow(kind, t, id)).filter(t => str(t.stream_id ?? t.series_id));
}

async function wholeCatalog(login: Login, kind: Kind, signal?: AbortSignal | null): Promise<Row[]> {
  const categories = kind === 'movies' ? await movieCategories(login, signal) : await vodCategories(login, kind, signal);
  const perCategory = new Map<string, Row[]>();
  await eachLimited(categories, async (c) => {
    perCategory.set(str(c.category_id), await categoryTitles(login, kind, str(c.category_id), signal));
  });
  const titles = new Map<string, Row>();
  for (const c of categories) {
    for (const t of perCategory.get(str(c.category_id)) ?? []) {
      const id = str(t.stream_id ?? t.series_id);
      const known = titles.get(id);
      if (known) (known.category_ids as string[]).push(str(c.category_id));
      else titles.set(id, { ...t, category_ids: [str(c.category_id)] });
    }
  }
  return Array.from(titles.values());
}

function detailInfo(t: Row): Row {
  const minutes = Number(pick(t, 'runtime', 'duration')) || 0;
  return {
    plot: pick(t, 'plot', 'description', 'overview'),
    cast: names(t.cast ?? t.actors),
    director: names(t.director ?? t.directors),
    genre: names(t.genre ?? t.genres),
    releasedate: pick(t, 'released', 'release_date', 'year'),
    year: pick(t, 'year'),
    rating: pick(t, 'rating', 'imdb_rating'),
    duration_secs: minutes * 60,
    episode_run_time: minutes,
    movie_image: pick(t, 'poster', 'cover', 'image'),
    cover: pick(t, 'poster', 'cover', 'image'),
    backdrop_path: pick(t, 'fanart', 'backdrop', 'background'),
    imdb_id: pick(t, 'imdb_id'),
    youtube_trailer: pick(t, 'trailer', 'youtube_trailer'),
  };
}

async function movieInfo(login: Login, id: string, signal?: AbortSignal | null): Promise<Row> {
  if (isOnAirEvent(id)) return eventInfo(login, id, signal);
  const answer = await api(login, `/info/movies/${encodeURIComponent(id)}`, signal);
  const t = titleOf(list(answer)[0] ?? row(row(answer).data));
  titleListener?.(login.username, titleFrom(t, 'vod'));
  return { info: detailInfo(t), movie_data: { stream_id: id, name: pick(t, 'title', 'name'), container_extension: 'm3u8' } };
}

async function seriesInfo(login: Login, id: string, signal?: AbortSignal | null): Promise<Row> {
  const answer = await api(login, `/info/tvshows/${encodeURIComponent(id)}`, signal);
  const t = titleOf(list(answer)[0] ?? row(row(answer).data));
  titleListener?.(login.username, titleFrom(t, 'series'));
  const episodes: Record<string, Row[]> = {};
  for (const season of Array.isArray(t.meta_episodes) ? t.meta_episodes as unknown[] : []) {
    for (const e of rows(season)) {
      const s = pick(e, 'season');
      const n = pick(e, 'episode');
      if (!s || !n) continue;
      (episodes[s] = episodes[s] ?? []).push({
        id: `${id}~${s}~${n}`, title: pick(e, 'title', 'name'), season: Number(s), episode_num: Number(n), container_extension: 'm3u8',
        info: {
          plot: pick(e, 'plot', 'description'), movie_image: pick(e, 'screenshot', 'fanart', 'image'),
          duration_secs: (Number(pick(e, 'duration', 'runtime')) || 0) * 60,
        },
      });
    }
  }
  return { info: { ...detailInfo(t), name: pick(t, 'title', 'name') }, episodes };
}

// ---- account data ----------------------------------------------------------

export interface OnAirProfile { number: number; name: string; photo?: string }

interface EpisodePlace { season: number; episode: number; seconds: number; watched: boolean }

export interface OnAirHistory {
  watchedAt: number;
  /** Seconds into a movie. */
  seconds: number;
  /** A show's last watched episode. */
  recent: EpisodePlace | null;
  episodes: EpisodePlace[];
}

export interface OnAirTitle {
  kind: 'vod' | 'series' | 'live';
  id: string;
  name: string;
  poster: string;
  rating: string;
  minutes: number;
  episodes: { season: number; episode: number; title: string; minutes: number; image: string }[];
  history: OnAirHistory | null;
}

function placeFrom(value: unknown): EpisodePlace {
  const p = row(value);
  return { season: Number(p.season), episode: Number(p.episode), seconds: Number(p.seconds) || 0, watched: !!p.looks_watched };
}

function historyFrom(value: unknown): OnAirHistory | null {
  const h = row(value);
  // Microseconds are more than every engine's date parser takes.
  const watchedAt = Date.parse(str(h.last_watched_at).replace(/(\.\d{3})\d+/, '$1'));
  if (!watchedAt) return null;
  const data = row(h.data);
  return {
    watchedAt,
    seconds: Number(data.seconds) || 0,
    recent: h.recent ? placeFrom(h.recent) : null,
    episodes: Object.keys(data).filter(key => /^\d+-\d+$/.test(key)).map(key => placeFrom(data[key])),
  };
}

function titleFrom(value: Row, kind: OnAirTitle['kind']): OnAirTitle {
  const t = titleOf(value);
  const seasons = Array.isArray(t.meta_episodes) ? t.meta_episodes as unknown[] : [];
  return {
    kind,
    id: kind === 'live' ? str(t.id) : pick(t, 'imdb_id'),
    name: pick(t, 'title', 'name'),
    poster: pick(t, 'poster', 'logo'),
    rating: pick(t, 'rating'),
    minutes: Number(pick(t, 'runtime')) || 0,
    episodes: seasons.reduce<OnAirTitle['episodes']>((all, season) => all.concat(rows(season).map(e => ({
      season: Number(e.season), episode: Number(e.episode), title: pick(e, 'title'),
      minutes: Number(e.duration) || 0, image: pick(e, 'screenshot'),
    }))), []),
    history: historyFrom(t.history),
  };
}

let titleListener: ((username: string, title: OnAirTitle) => void) | null = null;

/** Called with each title whose details load, before the details are returned. */
export function setTitleListener(listener: typeof titleListener): void {
  titleListener = listener;
}

// Some addresses come with spaces, some already escaped.
function decodeUri(url: string): string {
  try { return decodeURI(url); } catch { return url; }
}

export async function loadOnAirProfiles(login: Login): Promise<OnAirProfile[]> {
  return list(await api(login, '/profiles'))
    .map((p) => {
      const photo = pick(row(p.new_avatar), 'url') || pick(p, 'avatar');
      return { number: Number(p.profile_number), name: pick(p, 'name'), ...(/^https?:/.test(photo) ? { photo: encodeURI(decodeUri(photo)) } : {}) };
    })
    .filter(p => p.number > 0);
}

export async function loadOnAirRecent(login: Login): Promise<OnAirTitle[]> {
  const [movies, shows] = await Promise.all([api(login, '/history/movies/recent'), api(login, '/history/tvshows/recent')]);
  return list(movies).map(t => titleFrom(t, 'vod')).concat(list(shows).map(t => titleFrom(t, 'series'))).filter(t => t.id);
}

const FAVORITE_PATHS = { vod: 'movie', series: 'tvshow', live: 'livetv' };

export async function loadOnAirFavorites(login: Login, kind: OnAirTitle['kind']): Promise<OnAirTitle[]> {
  const found = await pages(async offset =>
    list(await api(login, `/favorite/${FAVORITE_PATHS[kind]}/list/${String(offset)}/${String(PAGE)}`)));
  return found.map(t => titleFrom(t, kind)).filter(t => t.id);
}

/** Best effort, and only for a chosen profile: another person's list must not change. */
export async function sendOnAirFavorite(login: Login, kind: OnAirTitle['kind'], id: string, on: boolean): Promise<void> {
  // A saved replay stays on this TV: the account keeps those apart from movies.
  if (isOnAirEvent(id)) return;
  try {
    if (!await chosenOnAirProfile(login)) return;
    await api(login, `/favorite/${FAVORITE_PATHS[kind]}/${encodeURIComponent(id)}`, null, on ? 'POST' : 'DELETE');
  } catch { /* the next sync shows what the account holds */ }
}

export function onAirChannelId(url: string): string | null {
  const target = mediaTarget(url);
  return target?.kind === 'live' ? target.id : null;
}

// ---- the Xtream side -------------------------------------------------------

async function accountInfo(login: Login, signal?: AbortSignal | null): Promise<Row> {
  const now = new Date();
  let auth = 1;
  try {
    await api(login, '/user', signal);
  } catch (error) {
    if (!(error instanceof OnAirError) || error.status < 400 || error.status >= 500 || error.status === 429) throw error;
    auth = 0;
  }
  return {
    user_info: { auth, status: auth ? 'Active' : '', exp_date: null, max_connections: 0, active_cons: 0, allowed_output_formats: ['m3u8'] },
    server_info: { timestamp_now: Math.floor(now.getTime() / 1000), time_now: now.toISOString().slice(0, 19).replace('T', ' '), timezone: 'UTC' },
  };
}

async function playerApi(login: Login, query: URLSearchParams, signal?: AbortSignal | null): Promise<unknown> {
  const category = query.get('category_id');
  switch (query.get('action')) {
    case null: return accountInfo(login, signal);
    case 'get_live_categories':
      return (await liveCategories(login, signal)).map(c => ({ category_id: c.id, category_name: c.name, parent_id: 0 }));
    case 'get_live_streams':
      return (await liveChannels(login)).map(c => ({
        stream_id: c.id, name: c.name, stream_icon: c.logo, epg_channel_id: c.id,
        category_id: c.categoryIds[0], category_ids: c.categoryIds, tv_archive: 0,
      }));
    case 'get_vod_categories': return movieCategories(login, signal);
    case 'get_series_categories': return vodCategories(login, 'tvshow', signal);
    case 'get_vod_streams': return category ? categoryTitles(login, 'movies', category, signal) : wholeCatalog(login, 'movies', signal);
    case 'get_series': return category ? categoryTitles(login, 'tvshow', category, signal) : wholeCatalog(login, 'tvshow', signal);
    case 'get_vod_info': return movieInfo(login, query.get('vod_id') ?? '', signal);
    case 'get_series_info': return seriesInfo(login, query.get('series_id') ?? '', signal);
    case 'get_short_epg': return shortGuide(login, query.get('stream_id') ?? '', Number(query.get('limit')) || 4, signal);
    case 'get_simple_data_table': return shortGuide(login, query.get('stream_id') ?? '', 0, signal);
    default: return [];
  }
}

interface MediaTarget { kind: string; login: Login; id: string }

function mediaTarget(url: string): MediaTarget | null {
  const m = HOST.test(url) ? /\/(live|movie|series)\/([^/]+)\/([^/]+)\/([^/?#]+?)(?:\.[a-z0-9]+)?(?:[?#].*)?$/i.exec(url) : null;
  return m && {
    kind: m[1],
    login: { username: decodeURIComponent(m[2]), password: decodeURIComponent(m[3]) },
    id: decodeURIComponent(m[4]),
  };
}

const WATCHED_SHARE = 0.9;
// A title opened and left at once must not replace a place far into it.
const MIN_REPORT_SECONDS = 15;

/** Saves the place in a movie or episode to the account, so the provider's
 *  other apps continue from it. Best effort: the local place is already kept. */
let reporting: Promise<void> = Promise.resolve();

export function reportOnAirPosition(url: string, position: number, duration: number): Promise<void> {
  const sent = sendPosition(url, position, duration);
  reporting = Promise.all([reporting, sent]).then(() => undefined);
  return sent;
}

/** Resolves once the places reported so far were sent, or took too long. */
export function onAirPositionsSent(): Promise<void> {
  return Promise.race([reporting, new Promise<void>((resolve) => { setTimeout(resolve, 3000); })]);
}

async function sendPosition(url: string, position: number, duration: number): Promise<void> {
  const target = mediaTarget(url);
  const seconds = Math.round(position);
  if (!target || target.kind === 'live' || seconds < MIN_REPORT_SECONDS) return;
  if (!await chosenOnAirProfile(target.login)) return;
  const event = isOnAirEvent(target.id);
  const [id, season, episode] = (event ? target.id.slice(EVENT.length) : target.id).split('~').map(encodeURIComponent);
  const watched = duration > 0 && position >= duration * WATCHED_SHARE ? 1 : 0;
  const path = event ? `/event/history/position/${id}/${String(seconds)}` : target.kind === 'movie'
    ? `/history/movie/position/${id}/${String(seconds)}`
    : `/history/tvshow/position/${id}/${season}/${episode}/${String(seconds)}/${String(watched)}`;
  try {
    await api(target.login, path, null, 'PUT');
  } catch { /* the next save tries again */ }
}

async function signedLink(login: Login, path: string, signal?: AbortSignal | null): Promise<string> {
  const link = pick(row(row(await api(login, path, signal)).data), 'secure_link');
  if (!/^https?:\/\//i.test(link)) throw new OnAirError(404);
  return link;
}

/** The signed address behind a bridge media URL; any other URL comes back as is. */
export async function resolveOnAirStream(url: string, signal?: AbortSignal | null): Promise<string> {
  const target = mediaTarget(url);
  if (!target) return url;
  const { kind, login, id } = target;
  const path = kind === 'live' ? `/play/livetv.epg/${encodeURIComponent(id)}.m3u8`
    : isOnAirEvent(id) ? `/play/event/${encodeURIComponent(id.slice(EVENT.length))}`
    : kind === 'movie' ? `/play/movie/${encodeURIComponent(id)}`
      : `/play/tvshow/${id.split('~').map(encodeURIComponent).join('/')}`;
  const copy = kind === 'live' ? await bestCopyOf(login, id) : '';
  if (copy) {
    try {
      return await signedLink(login, `/play/livetv/${encodeURIComponent(copy)}.m3u8`, signal);
    } catch (error) {
      // Copies come and go; the service's own pick still plays.
      if (!(error instanceof OnAirError)) throw error;
    }
  }
  return signedLink(login, path, signal);
}

async function answer(url: string, init?: RequestInit): Promise<Response> {
  const signal = init?.signal;
  const parsed = new URL(url);
  const endpoint = parsed.pathname.split('/').pop() ?? '';
  const login = { username: parsed.searchParams.get('username') ?? '', password: parsed.searchParams.get('password') ?? '' };
  const text = (body: string, type: string): Response => new Response(body, { status: 200, headers: { 'Content-Type': type } });
  try {
    if (endpoint === 'player_api.php') return text(JSON.stringify(await playerApi(login, parsed.searchParams, signal)), 'application/json');
    if (endpoint === 'get.php') return text(await playlist(login, parsed.origin, signal), 'audio/x-mpegurl');
    if (endpoint === 'xmltv.php') return text(await xmltv(login, signal), 'application/xml');
    return await nativeFetch(await resolveOnAirStream(url, signal), init);
  } catch (error) {
    if (error instanceof OnAirError) return new Response('', { status: error.status >= 400 ? error.status : 502 });
    throw error;
  }
}

function globalScope(): { fetch: typeof fetch } {
  return self;
}

/** Installed once per thread, before any request. */
export function installOnAirBridge(scope: { fetch: typeof fetch } = globalScope()): void {
  baseFetch = scope.fetch.bind(scope);
  scope.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return HOST.test(url) ? answer(url, init) : baseFetch(input, init);
  };
}

// Generates the README pictures of the On Air Hub build.
//
//   node esbuild.config.mjs && node scripts/generate-onair-screenshots.mjs
//
// It drives the real app from dist/ in headless Chrome against a made-up
// account: every channel, title, team, person, and picture below is invented.
// Nothing here reaches the network, and nothing ships in the app.

import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const OUT = 'docs/onair';
const HOUR = 3600000;
// The real time: the worker that keeps the guide has a clock no test can set.
const NOW = Date.now();
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

// ---- made-up pictures -------------------------------------------------------

const PALETTES = [
  ['#0f2027', '#2c7a8c', '#f2c14e'], ['#1a0b2e', '#8a2d6b', '#ff9a56'], ['#0b132b', '#3a506b', '#5bc0be'],
  ['#2b0a0a', '#a63a2b', '#ffd6a5'], ['#10241b', '#3f7d58', '#e9f5b5'], ['#151515', '#5a4fcf', '#c9b6ff'],
  ['#241705', '#b5702a', '#ffe8c2'], ['#071e3d', '#1f6fb2', '#e8f1f5'],
];
const SHAPES = [
  '<circle cx="150" cy="150" r="62" fill="C"/><path d="M0 330L70 235 130 290 205 190 300 310V450H0Z" fill="A"/>',
  '<path d="M0 300Q75 255 150 300T300 300V450H0Z" fill="A"/><path d="M95 285h110l-22 32h-66z" fill="C"/><path d="M148 170v110h-55z" fill="C" opacity=".85"/>',
  '<path d="M20 450V230h55V170h60v90h40V130h60v120h45v200z" fill="A"/><circle cx="225" cy="85" r="26" fill="C"/>',
  '<path d="M150 90l48 120 100 14-78 68 26 120-96-62-96 62 26-120-78-68 100-14z" fill="C" opacity=".8"/>',
  '<path d="M130 450V250h40v200z" fill="A"/><path d="M150 90L240 270H60z" fill="A"/><circle cx="70" cy="100" r="22" fill="C"/>',
  '<circle cx="150" cy="190" r="92" fill="none" stroke="C" stroke-width="16"/><circle cx="150" cy="190" r="40" fill="C"/>',
];

function art(title, seed) {
  const [dark, mid, light] = PALETTES[seed % PALETTES.length];
  const shape = SHAPES[(seed * 5 + 1) % SHAPES.length].replace(/"A"/g, `"${dark}"`).replace(/"C"/g, `"${light}"`);
  const lines = title.toUpperCase().split(' ').reduce((all, word) => {
    const last = all[all.length - 1];
    if (last && `${last} ${word}`.length <= 12) all[all.length - 1] = `${last} ${word}`; else all.push(word);
    return all;
  }, []);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450"><defs><linearGradient id="g" x2="0" y2="1">
    <stop stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs><rect width="300" height="450" fill="url(#g)"/>${shape}
    <rect y="330" width="300" height="120" fill="${dark}" opacity=".72"/>${lines.map((line, i) =>
    `<text x="150" y="${String(398 - (lines.length - 1) * 16 + i * 32)}" fill="${light}" font-family="Arial" font-weight="700" font-size="28" text-anchor="middle">${line}</text>`).join('')}</svg>`;
}

function badge(text, seed) {
  const [dark, mid, light] = PALETTES[seed % PALETTES.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="135"><rect width="240" height="135" rx="22" fill="${mid}"/>
    <rect y="100" width="240" height="35" fill="${dark}" opacity=".5"/><text x="120" y="86" fill="${light}" font-family="Arial" font-weight="700" font-size="56" text-anchor="middle">${text}</text></svg>`;
}

function face(seed) {
  const [dark, mid, light] = PALETTES[seed % PALETTES.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><rect width="240" height="240" fill="${mid}"/>
    <circle cx="120" cy="98" r="46" fill="${light}"/><path d="M30 240q0-84 90-84t90 84z" fill="${dark}"/></svg>`;
}

// The "video": a night game seen from the stands.
const SCENE = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice">
  <defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#0a1024"/><stop offset="1" stop-color="#24406e"/></linearGradient>
  <linearGradient id="f" x2="0" y2="1"><stop stop-color="#2f8f4e"/><stop offset="1" stop-color="#17502c"/></linearGradient></defs>
  <rect width="1280" height="720" fill="url(#s)"/><path d="M0 250Q640 150 1280 250V340H0Z" fill="#141c33"/>
  <g fill="#8fa3cc" opacity=".55">${Array.from({ length: 260 }, (_, i) => `<circle cx="${String((i * 97) % 1280)}" cy="${String(236 + (i * 53) % 86)}" r="3"/>`).join('')}</g>
  <path d="M0 330H1280V720H0Z" fill="url(#f)"/><g stroke="#e8f5ec" stroke-width="5" fill="none" opacity=".8"><path d="M0 352H1280M640 352V720"/><ellipse cx="640" cy="530" rx="190" ry="78"/></g>
  <g fill="#fff7d6"><rect x="150" y="70" width="120" height="44" rx="6"/><rect x="1010" y="70" width="120" height="44" rx="6"/></g>
  <g fill="#31405f"><rect x="205" y="114" width="10" height="130"/><rect x="1065" y="114" width="10" height="130"/></g>
  ${[[420, 470, '#f25f5c'], [530, 600, '#f25f5c'], [330, 590, '#f25f5c'], [760, 455, '#f7f7ff'], [860, 575, '#f7f7ff'], [980, 480, '#f7f7ff']].map(([x, y, c]) =>
    `<g transform="translate(${String(x)} ${String(y)})"><ellipse cy="46" rx="22" ry="6" fill="#0c2a17" opacity=".6"/><circle cy="-34" r="10" fill="#e0ac84"/><rect x="-12" y="-24" width="24" height="36" rx="8" fill="${c}"/><rect x="-10" y="10" width="8" height="34" fill="#1b2340"/><rect x="3" y="10" width="8" height="34" fill="#1b2340"/></g>`).join('')}
  <circle cx="610" cy="622" r="9" fill="#fff"/></svg>`);

// ---- the made-up account ----------------------------------------------------

const pictures = new Map();
function picture(name, svg) {
  if (!pictures.has(`/${name}.png`)) pictures.set(`/${name}.png`, svg);
  return `https://img.example/${name}.png`;
}

const MOVIES = ['Harbor Lights', 'Paper Moons', 'The Last Orchard', 'Red Canyon', 'Quiet Signal', 'Northbound', 'Glass Garden',
  'Second Sunrise', 'The Cartographer', 'Velvet Static', 'Low Tide', 'Copper Sky', 'Winter Radio', 'Nine Lanterns', 'Far Meridian', 'Salt and Iron'];
const SHOWS = ['Night Ferry', 'Station Eleven Oaks', 'Small Hours', 'The Weatherman', 'Hollow Pines', 'Second Shift', 'Kite Season', 'Blue Hour'];
const CHANNELS = [['Metro One', 'M1', 'The Evening Desk'], ['Apex Sports 1', 'A1', 'Rovers at Comets'], ['Grand Cinema', 'GC', 'Harbor Lights'],
  ['Terra Docs', 'TD', 'Rivers of Ice'], ['Drama Lab', 'DL', 'Night Ferry'], ['Kids Planet', 'KP', 'Robot Picnic'], ['PulseMusic', 'PM', 'Friday Mixtape'],
  ['Apex Sports 2', 'A2', 'Pitchside Live'], ['Civic TV', 'CV', 'Town Hall Tonight'], ['Reel One', 'R1', 'Copper Sky'], ['Wayfarer', 'WF', 'Slow Trains'], ['Skyline News', 'SN', 'World at Eight']];
const TEAMS = ['Rovers', 'Comets', 'Harbor City', 'Ironwood', 'Falcons', 'Tidewater', 'Summit', 'Lakeside'];

const history = (i, seconds, extra = {}) => ({ last_watched_at: new Date(NOW - (i + 1) * 5 * HOUR).toISOString(), data: { seconds }, ...extra });
const movie = (name, i) => ({
  imdb_id: `tt${String(100 + i)}`,
  meta: { imdb_id: `tt${String(100 + i)}`, title: name, runtime: '110', year: String(2026 - (i % 6)), rating: (8.4 - (i % 9) * 0.2).toFixed(1), poster: picture(`m${String(i)}`, art(name, i)), plot: 'An invented film for this picture.' },
  history: i < 5 ? history(i, [1500, 4100, 6500, 2600, 900][i]) : null,
});
const show = (name, i) => ({
  imdb_id: `tt${String(300 + i)}`,
  meta: { imdb_id: `tt${String(300 + i)}`, title: name, year: String(2025 - (i % 4)), poster: picture(`s${String(i)}`, art(name, i + 3)),
    meta_episodes: [[{ season: 1, episode: i + 2, title: `Part ${String(i + 2)}`, duration: 48 }]] },
  history: i < 4 ? { last_watched_at: new Date(NOW - (i + 2) * 9 * HOUR).toISOString(), recent: { season: 1, episode: i + 2, seconds: 700 + i * 500 }, data: { [`1-${String(i + 2)}`]: { season: 1, episode: i + 2, seconds: 700 + i * 500 } } } : null,
});
const movies = MOVIES.map(movie);
const shows = SHOWS.map(show);
const channels = CHANNELS.map(([name, mark], i) => ({ id: `ch${String(i + 1)}`, name, logo: picture(`c${String(i)}`, badge(mark, i)) }));
const sports = ['Football', 'Hockey', 'Basketball'];
const game = (sport, i) => {
  const at = (sport * 3 + i * 2) % TEAMS.length;
  return {
    id: sport * 10 + i + 1, team_a: TEAMS[at], team_b: TEAMS[(at + 1) % TEAMS.length], team_a_score: i ? 0 : 2, team_b_score: i ? 0 : 1,
    team_a_logo: picture(`t${String(at)}`, badge(TEAMS[at][0], at)), team_b_logo: picture(`t${String((at + 1) % 8)}`, badge(TEAMS[(at + 1) % 8][0], (at + 1) % 8)),
    venue_name: 'Example Arena', started_at: Math.floor((NOW + (i * 1.5 - 0.7) * HOUR) / 1000), is_ended: false, available_on_epg_ids: [{ name: 'Apex Sports 1', epgId: 'ch2' }],
  };
};
const stamp = (time) => `${new Date(time).toISOString().replace(/\D/g, '').slice(0, 14)} +0000`;
const guide = (id) => {
  const i = Number(id.slice(2)) - 1;
  const names = [CHANNELS[i][2], 'Late Edition', 'Up All Night', 'Before Dawn'];
  const lengths = [[1, 1.5, 2], [2, 1, 1.5], [1.5, 2, 1]][i % 3];
  const full = [];
  let from = NOW - 24 * 60000 - (i % 2) * HOUR / 2;
  names.forEach((title, n) => {
    const to = from + (lengths[n % 3]) * HOUR;
    full.push({ start: stamp(from), stop: stamp(to), title, desc: 'An invented program for this picture.' });
    from = to;
  });
  return { id, name: id, full };
};

function answer(path) {
  let m;
  if (path === '/login') return { token: 'demo' };
  if (path === '/profiles') return ['Ana', 'Ben', 'Cleo', 'Dan'].map((name, i) => ({ profile_number: i + 1, name, new_avatar: { url: picture(`p${String(i)}`, face(i + 1)) } }));
  if (path === '/info/livetv/categories') return ['News', 'Sports', 'Movies', 'Documentary', 'Kids', 'Music'].map((name, i) => ({ id: i + 1, name }));
  if ((m = /^\/info\/livetv\/categories\/(\d+)\/0\//.exec(path))) return m[1] === '1' ? channels : channels.filter((_, i) => i % 6 === Number(m[1]) - 1);
  if (path.startsWith('/info/movies/categories/0/')) return ['Trending', 'New', 'Family Night'].map((name, i) => ({ id: i + 1, name }));
  if ((m = /^\/info\/movies\/items\/(\d)\/0\//.exec(path))) return { id: Number(m[1]), infos: movies.slice((Number(m[1]) - 1) * 4).concat(movies.slice(0, 3)) };
  if (path.startsWith('/info/tvshows/categories')) return [{ id: 1, name: 'Popular' }];
  if (/^\/info\/tvshows?\/items\/1\/0\//.test(path)) return { id: 1, infos: shows };
  if ((m = /^\/info\/movies\/(tt\d+)$/.exec(path))) return movies.filter(t => t.imdb_id === m[1]);
  if (path === '/history/movies/recent') return movies.filter(t => t.history);
  if (path === '/history/tvshows/recent') return shows.filter(t => t.history);
  if (path === '/event/categories') return sports.map((name, i) => ({ id: i + 1, name, logo_url: picture(`sp${String(i)}`, badge(name.slice(0, 2).toUpperCase(), i + 2)) }));
  if ((m = /^\/event\/files\/(\d+)\/0\//.exec(path))) return Array.from({ length: 6 }, (_, i) => ({ id: `r${m[1]}${String(i)}`, title: `${TEAMS[(i + Number(m[1])) % 8]} vs ${TEAMS[(i * 3 + Number(m[1]) + 1) % 8]}`, event_date: new Date(NOW - (i + 1) * 26 * HOUR).toISOString() }));
  if (path.startsWith('/info/sport-livetv/categories')) return sports.map((name, i) => ({ id: i + 1, name, show_score: true, events: [0, 1, 2].map(n => game(i, n)) }));
  if ((m = /^\/epg\/(.+)$/.exec(path))) return decodeURIComponent(m[1]).split(',').map(guide);
  if (path.startsWith('/play/')) return { secure_link: 'https://cdn.example/demo.m3u8' };
  return [];
}

// ---- the run ------------------------------------------------------------------

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    const body = await readFile(join('dist', path === '/' ? 'index.html' : path));
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? (path === '/' ? 'text/html' : 'application/octet-stream') });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome', args: ['--mute-audio'] });
try {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  answer('/profiles'); answer('/event/categories'); sports.forEach((_, i) => [0, 1, 2].forEach(n => game(i, n)));
  const painter = await browser.newPage();
  for (const [name, svg] of pictures) {
    const [, width, height] = /width="(\d+)" height="(\d+)"/.exec(svg);
    await painter.setViewportSize({ width: Number(width), height: Number(height) });
    await painter.setContent(`<body style="margin:0;background:transparent">${svg}`);
    pictures.set(name, await painter.screenshot({ omitBackground: true }));
  }
  await painter.close();

  let page;
  const start = async () => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: 'America/Los_Angeles', locale: 'en-US' });
    page = await context.newPage();
    await context.route(url => url.hostname !== '127.0.0.1', async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      if (url.hostname === 'img.example') return route.fulfill({ status: 200, headers: cors, contentType: 'image/png', body: pictures.get(url.pathname) });
      if (url.hostname === 'easy-play.cc') return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ data: answer(url.pathname.replace(/^\/api/, '') + url.search) }) });
      return route.abort();
    });
    await page.addInitScript(({ scene }) => {
      if (!localStorage.getItem('iptv_playlists')) localStorage.setItem('iptv_playlists', JSON.stringify([
        { id: 'hub', name: 'On Air Hub', url: 'https://onairhub.io', source: 'xtream', xtream: { username: 'user', password: 'pass' } }]));
      // Headless Chrome has no such stream to play, so a drawn scene stands in.
      const proto = HTMLMediaElement.prototype;
      let paused = true;
      proto.load = () => undefined;
      proto.pause = () => { paused = true; };
      proto.play = function () {
        paused = false;
        void Promise.resolve().then(() => { this.dispatchEvent(new Event('loadedmetadata')); this.dispatchEvent(new Event('playing')); });
        return Promise.resolve();
      };
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Web0S Chrome/53.0' });
      Object.defineProperty(proto, 'readyState', { configurable: true, get: () => 4 });
      Object.defineProperty(proto, 'paused', { configurable: true, get: () => paused });
      Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1920 });
      Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 1080 });
      document.addEventListener('error', (event) => { if (event.isTrusted && event.target instanceof HTMLMediaElement) event.stopImmediatePropagation(); }, true);
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = `video{background:url("${scene}") center/cover!important}`;
        document.head.appendChild(style);
      });
    }, { scene: SCENE });
    await page.goto(`http://127.0.0.1:${String(server.address().port)}/`);
    await page.locator('.profile-tile').nth(3).waitFor();
  };

  const shot = async (name) => { await page.waitForTimeout(900); await page.screenshot({ path: `${OUT}/${name}.png` }); console.log(name); };
  const key = async (...names) => { for (const name of names) { await page.keyboard.press(name); await page.waitForTimeout(180); } };
  const remote = (code) => page.evaluate((keyCode) => {
    document.dispatchEvent(Object.defineProperty(new KeyboardEvent('keydown', { bubbles: true, cancelable: true }), 'keyCode', { value: keyCode }));
  }, code);
  const open = async (section) => { await page.locator(`[data-section="${section}"]`).click(); await page.waitForTimeout(700); };

  await start();
  await shot('profiles');
  await page.locator('.profile-tile').first().click();
  await page.getByText('Metro One').first().waitFor();
  await page.waitForTimeout(5000); // the notices of the first load
  await open('movies');
  await key('ArrowDown');
  await shot('movies');
  await open('sports-live');
  await key('ArrowDown');
  await shot('sports-live');
  await open('sports-replays');
  await key('ArrowDown');
  await shot('sports-vod');

  await open('live');
  await page.getByText('Apex Sports 1').first().click();
  await page.locator('#view-player').waitFor();
  await page.waitForTimeout(600);
  await key('ArrowUp');
  await shot('player-bar');
  await key('Escape');
  await remote(405);
  await open('movies');
  await key('ArrowDown');
  await shot('picture-in-picture');
  await open('epg');
  await key('ArrowDown');
  await shot('guide');

  // A channel counts as watched after five seconds of play.
  await page.keyboard.press('Escape');
  for (const name of ['Terra Docs', 'Metro One', 'Drama Lab', 'PulseMusic']) {
    await key('Escape', 'Escape');
    await open('live');
    await page.locator('.channel-item', { hasText: name }).click();
    await page.waitForTimeout(5800);
  }
  await key('Escape', 'Escape');
  await open('recent');
  await key('ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown');
  await page.locator('#view-recent .search-channel-tile').first().hover();
  await page.waitForTimeout(3500); // the exit notice
  await shot('recent');
} finally {
  await browser.close();
  server.close();
}

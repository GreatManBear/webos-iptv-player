import { expect, test } from './helpers';
import type { Page } from '@playwright/test';
import type { Channel } from '../src/types';
import { channelKey } from '../src/utils/channel-identity';

test.skip(process.env.ON_AIR_ONLY === '0', 'needs the On Air Hub build');

const PEOPLE = ['Ana', 'Ben', 'Cleo', 'Dan', 'Eve'];
const poster = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

async function setup(page: Page, saved = 'account', channelCount = 2): Promise<string[]> {
  const requests: string[] = [];
  await page.route('https://easy-play.cc/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      return;
    }
    const path = request.url().split('/api')[1];
    const profile = request.headers()['x-api-profile'] ?? '';
    requests.push(`${request.method()} ${path} ${profile}`);
    const movie = { imdb_id: 'tt1', meta: { imdb_id: 'tt1', title: 'First Movie', runtime: '100', poster, plot: 'A plot.' },
      history: profile === '2' ? { last_watched_at: '2026-01-01T00:00:00.000000Z', data: { seconds: 1800 } } : null };
    const pages: Record<string, unknown> = {
      '/login': { token: 'test-token' },
      '/profiles': PEOPLE.map((name, i) => ({ profile_number: i + 1, name })),
      '/info/livetv/categories': [{ id: 1, name: 'News' }],
      '/info/livetv/categories/1/0/200': [{ id: 11, name: 'Channel One', logo: poster }, { id: 12, name: 'Channel Two', logo: poster },
        ...Array.from({ length: channelCount - 2 }, (_, i) => ({ id: 13 + i, name: `Extra ${String(i + 3)}`, logo: poster }))],
      '/info/movies/categories/0/100': [{ id: 5, name: 'Popular' }],
      '/info/movies/items/5/0/100': { id: 5, infos: [movie] },
      '/info/movies/tt1': [movie],
      '/play/movie/tt1': { secure_link: 'https://cdn.example.com/movie.m3u8' },
      '/history/movies/recent': profile === '2' ? [movie] : [],
      '/play/livetv/11': { secure_link: 'https://cdn.example.com/11.m3u8' },
      '/play/livetv/12': { secure_link: 'https://cdn.example.com/12.m3u8' },
      '/info/sport-livetv/categories?offset=0&limit=50': [{ id: 1, name: 'Hockey', show_score: true, events: [{
        id: 9, team_a: 'Alphas', team_b: 'Bravos', team_a_score: 2, team_b_score: 1, started_at: Math.floor(Date.now() / 1000) - 600,
        is_ended: false, available_on_epg_ids: [{ name: 'Channel Two', epgId: '12' }],
      }] }],
    };
    await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ data: pages[path] ?? [] }) });
  });
  await page.addInitScript((kind) => {
    if (kind === 'none' || localStorage.getItem('iptv_playlists')) return;
    localStorage.setItem('iptv_playlists', JSON.stringify([kind === 'list'
      ? { id: 'list', name: 'List', url: 'https://starlite.best', source: 'xtream', xtream: { username: 'user', password: 'pass' } }
      : { id: 'hub', name: 'Hub', url: 'http://onairhub.io', source: 'xtream', xtream: { username: 'user', password: 'pass' } }]));
  }, saved);
  return requests;
}

test('a profile is chosen with the remote and its place in a movie comes in', async ({ page }) => {
  const requests = await setup(page);
  await page.goto('/');
  await expect(page.locator('.profile-tile')).toHaveCount(5);
  await expect(page.locator('.profile-tile.focused .profile-name')).toHaveText('Ana');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.profile-tile.focused .profile-name')).toHaveText('Ben');
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'test-output/onair-profiles.png' });
  await page.keyboard.press('Enter');
  await expect(page.locator('.profile-picker')).toBeHidden();
  await expect(page.getByText('Channel One').first()).toBeVisible();
  await page.screenshot({ path: 'test-output/onair-channels.png' });
  await expect.poll(() => requests).toContain('GET /history/movies/recent 2');
  await page.locator('[data-tab="movies"], [data-section="movies"]').first().click();
  await expect(page.getByText('Continue Watching')).toBeVisible();
  await page.screenshot({ path: 'test-output/onair-movies.png' });
  await page.getByText('First Movie').nth(1).click();
  const resume = page.locator('[data-action="resume"]');
  await expect(resume).toBeVisible();
  await page.screenshot({ path: 'test-output/onair-detail.png' });
  await resume.click();
  await expect.poll(() => requests).toContain('GET /play/movie/tt1 2');
});

test('a list login saved before signs in, and the corner button switches the profile', async ({ page }) => {
  const requests = await setup(page, 'list');
  await page.goto('/');
  await expect(page.locator('.profile-tile')).toHaveCount(5);
  await page.keyboard.press('Enter');
  const button = page.locator('.account-profile');
  await expect(button.locator('.account-profile-name')).toHaveText('Ana');
  await expect(page.getByText('Channel One').first()).toBeVisible();

  // The remote reaches it from the section tabs; Back changes nothing.
  await expect(page.locator('.tab-bar-item[data-section]')).toHaveCount(9);
  expect(await page.locator('.tab-bar-item[data-section]').evaluateAll(items => items.map(item => item.getAttribute('aria-label'))))
    .toEqual(['Movies', 'TV Shows', 'Sports Live', 'Sports VOD', 'Live TV', 'Guide', 'Recent', 'Search', 'Settings']);
  await page.keyboard.press('ArrowUp');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(button).toHaveClass(/focused/);
  await page.keyboard.press('Enter');
  await expect(page.locator('.profile-picker')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.profile-picker')).toBeHidden();
  await expect(button).toHaveClass(/focused/);
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(button.locator('.account-profile-name')).toHaveText('Ben');
  await expect.poll(() => requests).toContain('GET /history/movies/recent 2');

  // The next start goes on as Ben without asking.
  await page.reload();
  await expect(button.locator('.account-profile-name')).toHaveText('Ben');
  await expect(page.locator('.profile-picker')).toHaveCount(0);
});

test('Recent shows what is on a channel now', async ({ page }) => {
  await setup(page);
  await page.route('https://easy-play.cc/api/epg/**', route => route.fulfill({
    status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json',
    body: JSON.stringify(['11', '12'].map((id) => {
      const at = (hours: number) => `${new Date(Date.now() + hours * 3600000).toISOString().replace(/\D/g, '').slice(0, 14)} +0000`;
      return { id, name: id, full: [{ start: at(-1), stop: at(1), title: `Show on ${id}`, desc: '' }] };
    })),
  }));
  const key = channelKey({ url: 'http://onairhub.io/live/user/pass/11.m3u8' } as Channel);
  await page.addInitScript((channel) => {
    localStorage.setItem('iptv_recently_watched_live', JSON.stringify([{ channelKey: channel, updatedAt: Date.now() }]));
  }, key);
  await page.goto('/');
  await page.locator('.profile-tile').first().click();
  await page.locator('[data-tab="recent"], [data-section="recent"]').first().click();
  const tile = page.locator('#view-recent .search-channel-tile').first();
  await expect(tile.locator('.catalog-tile-name')).toHaveText('Channel One');
  await expect(tile.locator('.catalog-tile-sub')).toHaveText('Show on 11');
  await expect(tile.locator('.catalog-progress-fill')).toHaveAttribute('style', /width:\s*(49|50|51)%/);
  await page.screenshot({ path: 'test-output/onair-recent-now.png' });
});

test('Recent lists what the profile watched and comes back after a title', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  await page.locator('.profile-tile').nth(1).click();
  await expect(page.locator('.account-profile-name')).toHaveText('Ben');
  // Moving along the tabs shows the section; Down lands on its first title.
  await page.keyboard.press('ArrowUp');
  for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight');
  const tile = page.locator('#view-recent .catalog-tile');
  await expect(tile).toHaveCount(1);
  await expect(tile).toContainText('First Movie');
  await page.keyboard.press('ArrowDown');
  await expect(tile).toHaveClass(/focused/);
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-movies [data-action="resume"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#view-recent')).toBeVisible();
  await expect(tile).toHaveClass(/focused/);
});

test('On Air Hub is the only login offered, and a username and password are enough', async ({ page }) => {
  await setup(page, 'none');
  await page.goto('/');
  await page.locator('[data-section="settings"]').click();
  await expect(page.locator('#add-xtream')).toHaveText('Sign in');
  await expect(page.locator('#settings-ai, [data-settings-target="ai"]')).toHaveCount(0);
  await expect(page.locator('#add-playlist, #upload-entries, #add-epg-source')).toHaveCount(0);
  await page.locator('#add-xtream').click();
  await expect(page.locator('.xtream-card input:visible')).toHaveCount(2);
  await page.locator('.xtream-username').fill('user');
  await page.locator('.xtream-password').fill('pass');
  await page.locator('#save-settings').click();
  await expect(page.locator('.profile-tile')).toHaveCount(5);
});

// Playback without a decoder: play() reports a running picture.
async function fakePlayback(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const proto = HTMLMediaElement.prototype;
    let paused = true;
    proto.load = () => undefined;
    proto.pause = () => { paused = true; };
    proto.play = function () {
      paused = false;
      void Promise.resolve().then(() => {
        this.dispatchEvent(new Event('loadedmetadata'));
        this.dispatchEvent(new Event('playing'));
      });
      return Promise.resolve();
    };
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Web0S Chrome/53.0' });
    Object.defineProperty(proto, 'readyState', { configurable: true, get: () => 4 });
    Object.defineProperty(proto, 'paused', { configurable: true, get: () => paused });
    document.addEventListener('error', (event) => {
      if (event.isTrusted && event.target instanceof HTMLMediaElement) event.stopImmediatePropagation();
    }, true);
  });
}

// A remote key that a keyboard lacks: yellow is 405, Stop 413.
async function remoteKey(page: Page, code: number): Promise<void> {
  await page.evaluate((keyCode) => {
    document.dispatchEvent(Object.defineProperty(new KeyboardEvent('keydown', { bubbles: true, cancelable: true }), 'keyCode', { value: keyCode }));
  }, code);
}

async function signInAsAna(page: Page): Promise<void> {
  await page.goto('/');
  await page.locator('.profile-tile').first().click();
  await expect(page.getByText('Channel One').first()).toBeVisible();
}

test('a game in Sports Live plays its channel, and Back returns to the game', async ({ page }) => {
  await fakePlayback(page);
  await setup(page);
  await signInAsAna(page);
  await page.locator('[data-section="sports-live"]').click();
  const view = page.locator('#view-sports-live');
  await expect(view).toContainText('Alphas');
  await view.locator('[data-focusable]').first().click();
  await expect(page.getByText('Channel Two').last()).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await page.keyboard.press('Escape'); // hides the info bar
  await page.keyboard.press('Escape');
  await expect(view).toBeVisible();
  await expect(view.locator('.focused')).toContainText('Alphas');
});

test('the guide plays in its window, then full screen, and Back returns to the guide', async ({ page }) => {
  await fakePlayback(page);
  await setup(page);
  await signInAsAna(page);
  await page.locator('[data-section="epg"]').click();
  const view = page.locator('#view-epg');
  await expect(view).toContainText('Channel One');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const slot = page.locator('.epg-preview-slot');
  await expect(slot.locator('.epg-playing-label')).toHaveText('Now playing');
  await expect(slot.locator('.epg-playing-name')).toHaveText('1Channel One');
  await expect(page.locator('.tl-row.is-playing')).toHaveText(/Channel One/);
  await expect(page.locator('#view-player')).toBeHidden();
  await page.waitForTimeout(500);
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await page.keyboard.press('Escape'); // hides the info bar
  await page.keyboard.press('Escape');
  await expect(view).toBeVisible();
});

test('a click on the guide’s picture fills the screen, whatever row is lit, and so does OK on it', async ({ page }) => {
  await fakePlayback(page);
  await setup(page, 'account', 40);
  await signInAsAna(page);
  await page.locator('[data-section="epg"]').click();
  const slot = page.locator('.epg-preview-slot');
  const player = page.locator('#view-player');
  await expect(page.locator('#view-epg')).toContainText('Channel One');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(slot).toContainText('Channel One');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.epg-info-channel')).toHaveText('3Extra 3');
  // The picture's own bar and mark stay with the channel that plays.
  await expect(slot.locator('.epg-playing-name')).toHaveText('1Channel One');
  await expect(slot).toHaveClass(/is-playing/);
  await expect(page.locator('.tl-row.is-playing')).toHaveText(/Channel One/);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-output/onair-guide.png' });
  await slot.click();
  await expect(player).toBeVisible();
  await expect(player).toContainText('Channel One');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('#view-epg')).toBeVisible();
  await expect(page.locator('.tl-row.is-playing')).toHaveText(/Channel One/);
  // With the arrows: up to the tools, left to the picture.
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('[data-epg-tool="number"]')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowLeft');
  await expect(slot).toHaveClass(/focused/);
  await page.screenshot({ path: 'test-output/onair-guide-window.png' });
  await page.keyboard.press('Enter');
  await expect(player).toBeVisible();
});

test('the guide goes to a channel by its number, and moves by pages', async ({ page }) => {
  await fakePlayback(page);
  await setup(page, 'account', 120);
  await signInAsAna(page);
  await page.locator('[data-section="epg"]').click();
  const info = page.locator('.epg-info-channel');
  await expect(page.locator('#view-epg')).toContainText('Channel One');
  await page.keyboard.press('ArrowDown');
  // The number keys of the remote.
  await page.keyboard.press('8');
  await page.keyboard.press('7');
  await expect(page.locator('.number-entry')).toHaveText('87');
  await expect(info).toHaveText('87Extra 87');
  // The number pad on the screen, with the arrows.
  await page.keyboard.press('ArrowUp');
  await expect(info).toHaveText('86Extra 86');
  await page.locator('[data-epg-tool="number"]').click();
  const pad = page.locator('.channel-keypad');
  await expect(pad.locator('[data-keypad="1"]')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(pad.locator('.channel-keypad-name')).toHaveText('Channel Two');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(pad.locator('.channel-keypad-digits')).toHaveText('25');
  await expect(pad.locator('.channel-keypad-name')).toHaveText('Extra 25');
  await expect(pad.locator('[data-keypad="5"]')).toHaveClass(/focused/);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'test-output/onair-keypad.png' });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(pad).toBeHidden();
  await expect(info).toHaveText('25Extra 25');
  // A number no channel has leaves the pad open; Back closes it.
  await page.locator('[data-epg-tool="number"]').click();
  for (const key of ['9', '9', '9', 'go']) await pad.locator(`[data-keypad="${key}"]`).click();
  await expect(pad.locator('.channel-keypad-name')).toHaveText('No channel with this number');
  await page.keyboard.press('Escape');
  await expect(pad).toBeHidden();
  await expect(info).toHaveText('25Extra 25');
  // Pages: the buttons, and the channel keys from anywhere in the guide.
  const row = async (): Promise<number> => parseInt(await info.innerText(), 10);
  await page.locator('[data-epg-tool="page-down"]').click();
  const paged = await row();
  expect(paged).toBeGreaterThan(27);
  await remoteKey(page, 33);
  expect(await row()).toBe(25);
});

test('holding Down in the guide speeds up, and holding Up stops at the first channel', async ({ page }) => {
  await setup(page, 'account', 200);
  await signInAsAna(page);
  await page.locator('[data-section="epg"]').click();
  await expect(page.locator('#view-epg')).toContainText('Channel One');
  await page.keyboard.press('ArrowDown');
  const info = page.locator('.epg-info-channel');
  const hold = async (key: string, ms: number): Promise<number> => {
    for (const until = Date.now() + ms; Date.now() < until;) {
      await page.keyboard.down(key);
      await page.waitForTimeout(80);
    }
    await page.keyboard.up(key);
    return parseInt(await info.innerText(), 10);
  };
  expect(await hold('ArrowDown', 500)).toBeLessThan(12);
  await page.waitForTimeout(400);
  expect(await hold('ArrowDown', 3500)).toBeGreaterThan(60);
  await page.waitForTimeout(400);
  expect(await hold('ArrowUp', 6000)).toBe(1);
  await expect(page.locator('.epg-tl-focus')).toHaveClass(/focused/);
});

test('the picture stays in the corner while browsing, and Back makes it full screen', async ({ page }) => {
  await fakePlayback(page);
  await setup(page);
  await signInAsAna(page);
  await page.locator('[data-section="sports-live"]').click();
  await page.locator('#view-sports-live [data-focusable]').first().click();
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  await page.waitForTimeout(500);
  await remoteKey(page, 405);
  const corner = page.locator('.pip-frame');
  await expect(corner).toBeVisible();
  for (const section of ['movies', 'recent', 'settings', 'series']) {
    await page.locator(`[data-section="${section}"]`).click();
    await expect(page.locator(`#view-${section}`)).toBeVisible();
    await expect(corner).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#view-player')).toBeVisible();
  await expect(corner).toHaveCount(0);

  // Stop closes it from any page, also from the tabs.
  await remoteKey(page, 405);
  await expect(corner).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await remoteKey(page, 413);
  await expect(corner).toHaveCount(0);
  await expect(page.locator('#view-player')).toBeHidden();
});

test('the player’s own button makes the picture small, and Back undoes it from a title page and the tabs', async ({ page }) => {
  await fakePlayback(page);
  await setup(page);
  await signInAsAna(page);
  await page.locator('[data-section="sports-live"]').click();
  await page.locator('#view-sports-live [data-focusable]').first().click();
  await page.keyboard.press('Enter');
  const player = page.locator('#view-player');
  await expect(player).toBeVisible();
  // Only OK and the arrows: the control bar, its last button.
  const button = page.locator('.osd-controls [data-key="pip"]');
  await expect(button).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight');
  await expect(button).toHaveClass(/focused/);
  await page.keyboard.press('Enter');
  const corner = page.locator('.pip-frame');
  await expect(corner).toContainText('Full screen');
  await page.keyboard.press('Escape');
  await expect(player).toBeVisible();
  await expect(corner).toHaveCount(0);

  await remoteKey(page, 405);
  await expect(corner).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.tab-bar-item.focused')).toHaveCount(1);
  await expect(corner).toContainText('Full screen');
  await page.keyboard.press('Escape');
  await expect(player).toBeVisible();

  // The guide key works from the tabs and hands the channel to the guide's window; Stop closes it.
  await remoteKey(page, 405);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await remoteKey(page, 403);
  await expect(page.locator('.epg-preview-slot')).toContainText('Channel Two');
  await expect(page.locator('.tl-row.is-playing')).toHaveText(/Channel Two/);
  const box = (selector: string): Promise<number[]> => page.locator(selector).evaluate((el) => {
    const { left, top, width } = el.getBoundingClientRect();
    return [left, top, width].map(Math.round);
  });
  expect(await box('#video-player')).toEqual(await box('.epg-preview-slot'));
  await remoteKey(page, 413);
  await expect(page.locator('.epg-preview-slot')).not.toContainText('Channel Two');
});

test('pointing at the small picture and clicking it fills the screen', async ({ page }) => {
  await fakePlayback(page);
  await setup(page);
  await signInAsAna(page);
  await page.locator('[data-section="sports-live"]').click();
  await page.locator('#view-sports-live [data-focusable]').first().click();
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-player')).toBeVisible();
  for (const section of ['movies', 'settings', 'live']) {
    await remoteKey(page, 405);
    await expect(page.locator('.pip-frame')).toBeVisible();
    await page.locator(`[data-section="${section}"]`).click();
    await page.mouse.move(1500, 850);
    await page.mouse.move(1640, 905);
    await page.waitForTimeout(200);
    if (section === 'movies') await page.screenshot({ path: 'test-output/pip-pointer.png' });
    await page.mouse.down();
    await page.mouse.up();
    await expect(page.locator('#view-player')).toBeVisible();
    await expect(page.locator('.pip-frame')).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(page.locator('#view-player')).toBeVisible();
  }
});

test('Up and Down show the bar on a channel, and only the channel keys change it', async ({ page }) => {
  await fakePlayback(page);
  await setup(page);
  await signInAsAna(page);
  await page.getByText('Channel One').first().click();
  const player = page.locator('#view-player');
  await expect(player).toContainText('Channel One');
  const bar = player.locator('.osd-controls');
  for (const key of ['ArrowUp', 'ArrowDown']) {
    if (await bar.isVisible()) await page.keyboard.press('Escape');
    await expect(bar).toBeHidden();
    await page.keyboard.press(key);
    await expect(bar).toBeVisible();
    await expect(player).toContainText('Channel One');
  }
  await page.keyboard.press('ArrowDown');
  await expect(player.locator('[data-key="playpause"]')).toHaveClass(/focused/);
  await page.keyboard.press('ArrowUp');
  await remoteKey(page, 33);
  await expect(player).toContainText('Channel Two');
});

test('choosing another profile ends what the last one watched; Back from the list does not', async ({ page }) => {
  await fakePlayback(page);
  await setup(page);
  await signInAsAna(page);
  await page.getByText('Channel One').first().click();
  await expect(page.locator('#view-player')).toBeVisible();
  await remoteKey(page, 405);
  const corner = page.locator('.pip-frame');
  await expect(corner).toBeVisible();
  await page.locator('.account-profile').click();
  await expect(page.locator('.profile-picker')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.profile-picker')).toBeHidden();
  await expect(corner).toBeVisible();
  await page.locator('.account-profile').click();
  await page.locator('.profile-tile').nth(1).click();
  await expect(page.locator('.account-profile-name')).toHaveText('Ben');
  await expect(corner).toHaveCount(0);
  await expect(page.locator('#view-player')).toBeHidden();
});

import { expect, test } from './helpers';

const entry = (id: string, name: string): string => `#EXTINF:-1 tvg-id="${id}" tvg-name="${id}" group-title="News" ,${name}\nhttps://starlite.best/api/stream/u/p/livetv.epg/${id}.m3u8\n`;
const LIVE = '#EXTM3U\n' + entry('one.xx', 'Channel One') + entry('two.xx', 'Channel Two');
const MOVIES = '#EXTM3U\n' + entry('tt1', 'Fresh Film (2026)') + entry('tt2', 'Old Film (1994)');

test.skip(process.env.ON_AIR_ONLY !== '0', 'only the full build offers list logins');

test('people sharing a list login each keep their own history and channels', async ({ page }) => {
  await page.route(/starlite\.best|storage\.onairhub\.io|metahub\.space|strem\.io/, async (route) => {
    const url = route.request().url();
    const body = url.endsWith('/livetv') ? LIVE : url.endsWith('/movies') ? MOVIES : url.includes('/tvshows/') ? '#EXTM3U\n' : '';
    await route.fulfill({ status: body ? 200 : 404, headers: { 'access-control-allow-origin': '*' }, body });
  });
  await page.addInitScript(() => {
    if (localStorage.getItem('iptv_playlists')) return;
    const person = (id: string, name: string) => ({ id, name, url: 'https://starlite.best', source: 'xtream', xtream: { username: 'u', password: 'p', liveOutput: 'm3u8' } });
    localStorage.setItem('iptv_playlists', JSON.stringify([person('ana', 'Ana'), person('ben', 'Ben')]));
    localStorage.setItem('iptv_theme', '"oled-blue"');
    localStorage.setItem('iptv_selectedXtream', '"ana"');
    localStorage.setItem('iptv_profile_channels:ben', JSON.stringify({ favorites: [], recent: [{ channelKey: 'ben-only', updatedAt: 1 }] }));
    localStorage.setItem('iptv_resume', JSON.stringify({ 'ben:vod:tt2': { accountId: 'ben', kind: 'vod', itemId: 'tt2', name: 'Old Film', poster: '', ext: 'm3u8', position: 900, duration: 6000, updatedAt: Date.now() } }));
  });
  await page.goto('/');
  const picker = page.locator('.profile-picker');
  await expect(picker.locator('.profile-name')).toHaveText(['Ana', 'Ben']);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();
  await expect(page.locator('.channel-name').first()).toContainText('Channel One');
  expect(await page.evaluate(() => localStorage.getItem('iptv_selectedXtream'))).toBe('"ben"');
  expect(await page.evaluate(() => localStorage.getItem('iptv_profile_channels:ana'))).toContain('"recent":[]');
  await page.locator('.tab-bar-item', { hasText: 'Movies' }).first().click();
  await expect(page.getByText('New releases').first()).toBeVisible();
  await expect(page.getByText('Fresh Film').first()).toBeVisible();
  await expect(page.getByText('Continue Watching').first()).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-ben.png` });

  // The other person starts clean.
  await page.reload();
  await expect(picker).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-picker.png` });
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(page.locator('.channel-name').first()).toContainText('Channel One');
  await page.locator('.tab-bar-item', { hasText: 'Movies' }).first().click();
  await expect(page.getByText('Fresh Film').first()).toBeVisible();
  await expect(page.getByText('Continue Watching')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('iptv_profile_channels:ben'))).toContain('ben-only');
});

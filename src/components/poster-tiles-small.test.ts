// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../config';
import { html } from '../utils/dom';
import { morph } from '../utils/morph';
import { PosterTiles } from './poster-tiles';

const thumbs = vi.hoisted(() => ({
  ready: new Map<string, string>(),
  load: vi.fn<(url: string, urgent: boolean) => Promise<string>>(),
}));
vi.mock('../services/poster-thumbs', () => ({
  smallPoster: (url: string) => thumbs.ready.get(url),
  loadSmallPoster: thumbs.load,
}));

const flags = CONFIG as { ON_AIR_ONLY: boolean };
const upstream = CONFIG.ON_AIR_ONLY;
const settle = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, 0); });

describe('small On Air posters', () => {
  let container: HTMLElement;
  let tiles: PosterTiles;
  const show = (poster: string): void => {
    morph(container, html`<div class="catalog-poster-wrap" data-key="t1">${tiles.cell('Video 1', poster)}</div>`);
  };
  const img = (): HTMLImageElement => container.querySelector('img')!;

  beforeEach(() => {
    flags.ON_AIR_ONLY = true;
    thumbs.ready.clear();
    thumbs.load.mockReset().mockImplementation((url) => {
      const src = `blob:${url}`;
      thumbs.ready.set(url, src);
      return Promise.resolve(src);
    });
    container = document.createElement('div');
    tiles = new PosterTiles(container);
  });
  afterEach(() => { flags.ON_AIR_ONLY = upstream; });

  it('marks a logo so it is shown whole, before and after its copy is made', async () => {
    show('http://host/a.png#logo');
    expect(img().classList.contains('catalog-poster-logo')).toBe(true);
    await settle();
    show('http://host/a.png#logo');
    expect(img().getAttribute('src')).toBe('blob:http://host/a.png#logo');
    expect(img().classList.contains('catalog-poster-logo')).toBe(true);
    show('http://host/b.jpg');
    expect(img().classList.contains('catalog-poster-logo')).toBe(false);
  });

  it('never loads the full poster while its copy is made, and keeps the copy on the next render', async () => {
    show('http://host/a.jpg');
    expect(img().hasAttribute('src')).toBe(false);
    await settle();
    expect(img().getAttribute('src')).toBe('blob:http://host/a.jpg');
    const shown = img();
    show('http://host/a.jpg');
    expect(img()).toBe(shown);
    expect(img().getAttribute('src')).toBe('blob:http://host/a.jpg');
    expect(img().hasAttribute('data-poster-wait')).toBe(false);
  });

  it('follows a tile that is reused for another title', async () => {
    show('http://host/a.jpg');
    await settle();
    show('http://host/b.jpg');
    await settle();
    expect(img().getAttribute('src')).toBe('blob:http://host/b.jpg');
  });

  it('shows the poster itself when it has no copy', async () => {
    thumbs.load.mockImplementation(url => Promise.resolve(url));
    show('http://host/a.jpg');
    await settle();
    expect(img().getAttribute('src')).toBe('http://host/a.jpg');
    show('http://host/a.jpg');
    expect(img().getAttribute('src')).toBe('http://host/a.jpg');
  });

  it('leaves channel logos and embedded pictures alone', () => {
    expect(tiles.cell('Alpha', 'http://host/a.png', 'logo').value).toContain('src="http://host/a.png"');
    expect(tiles.cell('Video 1', 'data:image/gif;base64,AA').value).toContain('src="data:image/gif');
  });
});

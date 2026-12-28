// @vitest-environment jsdom

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const close = vi.fn();
const bitmap = vi.fn<(file: Blob, options: object) => Promise<object>>();
const request = vi.fn<(url: string) => Promise<Response>>();
const smallCopy = { size: 7 };
const formats: object[] = [];

class FakeCanvas {
  constructor(readonly width: number, readonly height: number) {}
  getContext = () => ({ drawImage: vi.fn() });
  convertToBlob = (options: object) => { formats.push(options); return Promise.resolve(smallCopy); };
}

describe('poster-shrink', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('OffscreenCanvas', FakeCanvas);
    vi.stubGlobal('createImageBitmap', bitmap);
    vi.stubGlobal('fetch', request);
    bitmap.mockReset().mockResolvedValue({ width: 300, height: 445, close });
    request.mockReset().mockImplementation(() => Promise.resolve(new Response('file')));
    close.mockReset();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('makes a tile-sized copy once and then reads it back, after a restart too', async () => {
    const first = await import('./poster-shrink');
    expect(await first.answerPoster({ id: 1, url: 'http://host/a.jpg' })).toEqual({ id: 1, small: smallCopy });
    expect(bitmap.mock.calls[0][1]).toMatchObject({ resizeWidth: first.POSTER_WIDTH });
    expect(close).toHaveBeenCalledOnce();

    vi.resetModules();
    const second = await import('./poster-shrink');
    expect(await second.answerPoster({ id: 2, url: 'http://host/a.jpg' })).toEqual({ id: 2, small: smallCopy });
    expect(request).toHaveBeenCalledOnce();
  });

  it('answers without a copy when the file cannot be read', async () => {
    const { answerPoster } = await import('./poster-shrink');
    request.mockRejectedValueOnce(new TypeError('e1'));
    expect(await answerPoster({ id: 1, url: 'http://host/a.jpg' })).toEqual({ id: 1, small: null });
    request.mockResolvedValueOnce(new Response('', { status: 404 }));
    expect(await answerPoster({ id: 2, url: 'http://host/a.jpg' })).toEqual({ id: 2, small: null });
  });

  it('keeps the see-through parts of a logo', async () => {
    const { answerPoster } = await import('./poster-shrink');
    await answerPoster({ id: 1, url: 'http://host/a.png#logo' });
    expect(formats.pop()).toEqual({ type: 'image/png' });
    await answerPoster({ id: 2, url: 'http://host/a.jpg' });
    expect(formats.pop()).toMatchObject({ type: 'image/jpeg' });
  });

  it('still answers without a database', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const { answerPoster } = await import('./poster-shrink');
    expect((await answerPoster({ id: 1, url: 'http://host/a.jpg' })).small).toEqual(smallCopy);
  });

  // The CDN keeps the first asker's CORS header with the address.
  it('asks under an address of its own on the TV and in the preview', async () => {
    const { readableUrl } = await import('./poster-shrink');
    expect(readableUrl('http://host/a.jpg', 'file:')).toBe('http://host/a.jpg?cors=tv');
    expect(readableUrl('http://host/a.png#logo', 'file:')).toBe('http://host/a.png?cors=tv');
    expect(readableUrl('http://host/a.jpg?b=1', 'http:')).toBe('http://host/a.jpg?b=1&cors=web');
  });
});

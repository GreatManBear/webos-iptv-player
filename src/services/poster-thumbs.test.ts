// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PosterReply, PosterRequest } from './poster-shrink';

class FakeWorker {
  static latest: FakeWorker | null = null;
  onmessage: ((event: { data: PosterReply }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  readonly asked: PosterRequest[] = [];
  readonly terminate = vi.fn();
  constructor(readonly url: string) { FakeWorker.latest = this; }
  postMessage(request: PosterRequest): void { this.asked.push(request); }
  urls(): string[] { return this.asked.map(({ url }) => url); }
  answer(url: string, small: Blob | null = new Blob(['s'])): void {
    this.onmessage!({ data: { id: this.asked.find(request => request.url === url)!.id, small } });
  }
}

describe('poster-thumbs', () => {
  let thumbs: typeof import('./poster-thumbs');
  let made = 0;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', FakeWorker);
    made = 0;
    URL.createObjectURL = vi.fn(() => `blob:${String(++made)}`);
    URL.revokeObjectURL = vi.fn();
    thumbs = await import('./poster-thumbs');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares one request per poster and remembers its copy', async () => {
    const first = thumbs.loadSmallPoster('u1', false);
    const second = thumbs.loadSmallPoster('u1', true);
    const worker = FakeWorker.latest!;
    expect(worker.urls()).toEqual(['u1']);
    worker.answer('u1');
    expect(await first).toBe('blob:1');
    expect(await second).toBe('blob:1');
    expect(thumbs.smallPoster('u1')).toBe('blob:1');
    expect(await thumbs.loadSmallPoster('u1', false)).toBe('blob:1');
    expect(worker.asked).toHaveLength(1);
  });

  it('makes a few at a time, those on screen first, the rest in page order', () => {
    for (const url of ['u1', 'u2', 'u3', 'u4', 'u5', 'u6']) void thumbs.loadSmallPoster(url, false);
    void thumbs.loadSmallPoster('u6', true);
    const worker = FakeWorker.latest!;
    expect(worker.urls()).toEqual(['u1', 'u2', 'u3']);
    worker.answer('u1');
    worker.answer('u2');
    expect(worker.urls()).toEqual(['u1', 'u2', 'u3', 'u6', 'u4']);
  });

  it('answers with the poster itself when it has no copy', async () => {
    const loading = thumbs.loadSmallPoster('u1', true);
    FakeWorker.latest!.answer('u1', null);
    expect(await loading).toBe('u1');
    expect(thumbs.smallPoster('u1')).toBeUndefined();
  });

  it('gives every poster back as it is once the worker fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const waiting = ['u1', 'u2', 'u3', 'u4'].map(url => thumbs.loadSmallPoster(url, false));
    FakeWorker.latest!.onerror!({ message: 'e1' });
    expect(await Promise.all(waiting)).toEqual(['u1', 'u2', 'u3', 'u4']);
    expect(await thumbs.loadSmallPoster('u5', true)).toBe('u5');
    expect(warn.mock.calls.flat()).toContain('event=art.small_posters.unavailable');
    expect(FakeWorker.latest!.terminate).toHaveBeenCalledOnce();
  });
});

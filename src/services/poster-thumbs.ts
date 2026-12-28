import { createLogger } from '../utils/logger';
import type { PosterReply, PosterRequest } from './poster-shrink';

// On Air Hub serves posters only at full size, up to 2000x2952: one page of
// them takes over 1 GB once decoded. A worker makes tile-sized copies.

const log = createLogger('PosterThumbs');
const WORKER = 'js/poster-worker.js';
const CONCURRENCY = 3;
const MAX_READY = 600;

const ready = new Map<string, string>();
const waiting = new Map<string, Array<(src: string) => void>>();
const queue: string[] = [];
const running = new Map<number, string>();
let worker: Worker | null = null;
let failed = false;
let nextId = 1;

/** The small copy's address once it is made. */
export function smallPoster(url: string): string | undefined {
  return ready.get(url);
}

/** Resolves to the small copy, or to `url` itself when it cannot be made. An
 *  urgent one, on screen now, goes before the others. */
export function loadSmallPoster(url: string, urgent: boolean): Promise<string> {
  const known = ready.get(url);
  if (known) return Promise.resolve(known);
  if (failed) return Promise.resolve(url);
  return new Promise((resolve) => {
    const others = waiting.get(url);
    if (others) others.push(resolve);
    else waiting.set(url, [resolve]);
    const at = queue.indexOf(url);
    if (at >= 0 && urgent) queue.splice(at, 1);
    // The next one is taken off the end.
    if (urgent && (at >= 0 || !others)) queue.push(url);
    else if (!others) queue.unshift(url);
    next();
  });
}

function next(): void {
  while (running.size < CONCURRENCY && queue.length) {
    const url = queue.pop()!;
    const id = nextId++;
    running.set(id, url);
    try {
      if (!worker) worker = start();
      const request: PosterRequest = { id, url };
      worker.postMessage(request);
    } catch (error) {
      giveUp(error);
      return;
    }
  }
}

function start(): Worker {
  const created = new Worker(new URL(WORKER, document.baseURI).href);
  created.onmessage = (event: MessageEvent<PosterReply>) => {
    const { id, small } = event.data;
    const url = running.get(id);
    if (url === undefined) return;
    running.delete(id);
    if (small) keep(url, URL.createObjectURL(small));
    settle(url, small ? ready.get(url)! : url);
    next();
  };
  created.onerror = (event) => { giveUp(event.message); };
  return created;
}

function keep(url: string, src: string): void {
  ready.set(url, src);
  if (ready.size <= MAX_READY) return;
  const oldest = ready.keys().next().value!;
  URL.revokeObjectURL(ready.get(oldest)!);
  ready.delete(oldest);
}

function settle(url: string, src: string): void {
  const done = waiting.get(url) ?? [];
  waiting.delete(url);
  for (const resolve of done) resolve(src);
}

// Every tile then shows the server's own file, as before.
function giveUp(reason: unknown): void {
  if (failed) return;
  failed = true;
  log.warn('Small posters unavailable', 'event=art.small_posters.unavailable', reason);
  worker?.terminate();
  worker = null;
  queue.length = 0;
  running.clear();
  for (const url of Array.from(waiting.keys())) settle(url, url);
}

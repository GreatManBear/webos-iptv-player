// The worker side of poster-thumbs.ts: a poster file in, a tile-sized copy out,
// kept in its own database so each poster is downloaded and shrunk once.

export interface PosterRequest { id: number; url: string }
export interface PosterReply { id: number; small: Blob | null }

interface Stored { url: string; small: Blob; at: number }

const DB = 'onair-posters';
const STORE = 'small';
/** Ends the address of a picture that is a logo: shown whole, see-through parts kept. */
export const LOGO_MARK = '#logo';
/** Tiles are 220px wide; the focused one is a little larger. */
export const POSTER_WIDTH = 300;
// About 30 KB each.
const MAX_STORED = 3000;
const PRUNE_TO = 2500;

let db: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  return db ?? (db = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'url' }).createIndex('at', 'at');
    };
    request.onsuccess = () => {
      const opened = request.result;
      opened.onclose = opened.onversionchange = () => { opened.close(); db = null; };
      prune(opened);
      resolve(opened);
    };
    request.onerror = () => { resolve(null); };
  }));
}

function prune(opened: IDBDatabase): void {
  const store = opened.transaction(STORE, 'readwrite').objectStore(STORE);
  const count = store.count();
  count.onsuccess = () => {
    let extra = count.result > MAX_STORED ? count.result - PRUNE_TO : 0;
    if (!extra) return;
    const cursor = store.index('at').openCursor();
    cursor.onsuccess = () => {
      if (!cursor.result || extra-- <= 0) return;
      cursor.result.delete();
      cursor.result.continue();
    };
  };
}

function read(opened: IDBDatabase, url: string): Promise<Blob | null> {
  return new Promise((resolve) => {
    const request = opened.transaction(STORE).objectStore(STORE).get(url) as IDBRequest<Stored | undefined>;
    request.onsuccess = () => { resolve(request.result?.small ?? null); };
    request.onerror = () => { resolve(null); };
  });
}

// The CDN keeps the CORS header of whoever asked first for an address: none for
// an <img>, one origin for a browser. So the TV and the preview each ask under
// an address of their own.
export function readableUrl(address: string, protocol = self.location.protocol): string {
  const url = address.split('#')[0];
  return `${url}${url.includes('?') ? '&' : '?'}cors=${/^https?:$/.test(protocol) ? 'web' : 'tv'}`;
}

async function shrink(url: string): Promise<Blob> {
  const response = await fetch(readableUrl(url));
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  const file = await response.blob();
  const picture = await createImageBitmap(file, { resizeWidth: POSTER_WIDTH, resizeQuality: 'medium' });
  try {
    // eslint-disable-next-line compat/compat -- an engine without it shows the full poster
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    canvas.getContext('2d')!.drawImage(picture, 0, 0);
    return await canvas.convertToBlob(url.endsWith(LOGO_MARK) ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.85 });
  } finally {
    picture.close();
  }
}

/** Never rejects: `small` is null when the page should show the file itself. */
export async function answerPoster({ id, url }: PosterRequest): Promise<PosterReply> {
  try {
    const opened = await openDb();
    const stored = opened && await read(opened, url);
    if (stored) return { id, small: stored };
    const small = await shrink(url);
    try {
      opened?.transaction(STORE, 'readwrite').objectStore(STORE).put({ url, small, at: Date.now() });
    } catch { /* The picture still shows; the next start shrinks it again. */ }
    return { id, small };
  } catch {
    return { id, small: null };
  }
}

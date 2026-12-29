import { CONFIG } from '../config';
import { fetchTextResult } from '../utils/fetch-helper';
import { fitWithin, measureBars, type TitleBars } from '../utils/picture-fit';

// Seek-bar pictures out of the stream itself: an HLS title can list its key
// frames in small playlists of their own (EXT-X-I-FRAME-STREAM-INF). One frame is
// read and decoded in software, so the TV's video decoder stays with the title.

export interface KeyFrame {
  start: number;
  duration: number;
  url: string;
  /** Bytes of `url` that hold the frame, or null for all of it. */
  range: { offset: number; length: number } | null;
}

interface Picture { url: string; width: number; height: number }

/** The server did not hand the frame over, which says nothing about the next one. */
export class KeyFrameFetchError extends Error {}

const FETCH_TIMEOUT = CONFIG.PLAYER.SEEK_PREVIEW_FETCH_TIMEOUT;

export function canDecodeKeyFrames(): boolean {
  return typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function';
}

function attribute(line: string, name: string): string {
  const match = new RegExp(`[:,]${name}=("[^"]*"|[^,]*)`).exec(line);
  return match ? match[1].replace(/^"|"$/g, '') : '';
}

/** The lightest H.264 key-frame playlist of a master, or ''. */
export function pickKeyFramePlaylist(master: string, masterUrl: string): string {
  let best = '';
  let least = Infinity;
  for (const line of master.split(/\r?\n/)) {
    if (line.indexOf('#EXT-X-I-FRAME-STREAM-INF:') !== 0) continue;
    const uri = attribute(line, 'URI');
    const bandwidth = Number(attribute(line, 'BANDWIDTH')) || 0;
    if (!uri || !/^avc[13]\./.test(attribute(line, 'CODECS')) || bandwidth >= least) continue;
    least = bandwidth;
    best = new URL(uri, masterUrl).href;
  }
  return best;
}

export function parseKeyFramePlaylist(text: string, url: string): KeyFrame[] {
  const out: KeyFrame[] = [];
  let start = 0;
  let duration = 0;
  let range: KeyFrame['range'] = null;
  let next = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    // Frames that need a separate header are fragmented MP4, which is not read here.
    if (line.indexOf('#EXT-X-MAP:') === 0) return [];
    if (line.indexOf('#EXTINF:') === 0) {
      duration = parseFloat(line.slice(8)) || 0;
    } else if (line.indexOf('#EXT-X-BYTERANGE:') === 0) {
      const match = /^(\d+)(?:@(\d+))?/.exec(line.slice(17));
      if (match) {
        const length = parseInt(match[1], 10);
        const offset = match[2] ? parseInt(match[2], 10) : next;
        range = { offset, length };
        next = offset + length;
      }
    } else if (line && line[0] !== '#') {
      if (duration > 0) out.push({ start, duration, url: new URL(line, url).href, range });
      start += duration;
      duration = 0;
      range = null;
    }
  }
  return out;
}

export function keyFrameAt(frames: readonly KeyFrame[], t: number): KeyFrame | null {
  let low = 0;
  let high = frames.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const frame = frames[middle];
    if (t < frame.start) high = middle - 1;
    else if (t >= frame.start + frame.duration) low = middle + 1;
    else return frame;
  }
  return null;
}

/** The H.264 bytes of the first picture in an MPEG-TS piece. */
export function videoFromTs(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  let pid = -1;
  for (let at = 0; at + 188 <= bytes.length && bytes[at] === 0x47; at += 188) {
    const packetPid = ((bytes[at + 1] & 0x1f) << 8) | bytes[at + 2];
    const fields = (bytes[at + 3] >> 4) & 3;
    let from = at + 4;
    if (fields & 2) from += 1 + bytes[from];
    if (!(fields & 1) || from >= at + 188) continue;
    const videoStart = (bytes[at + 1] & 0x40) && bytes[from] === 0 && bytes[from + 1] === 0
      && bytes[from + 2] === 1 && (bytes[from + 3] & 0xf0) === 0xe0;
    if (videoStart) {
      if (pid >= 0) break;
      pid = packetPid;
      from += 9 + bytes[from + 8];
    }
    if (packetPid !== pid || from >= at + 188) continue;
    const part = bytes.subarray(from, at + 188);
    parts.push(part);
    size += part.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** `avc1.PPCCLL` from the sequence header in an H.264 stream, or ''. */
export function h264Codec(data: Uint8Array): string {
  for (let i = 0; i + 6 < data.length; i++) {
    if (data[i] || data[i + 1] || data[i + 2] !== 1 || (data[i + 3] & 0x1f) !== 7) continue;
    let codec = 'avc1.';
    for (let k = 4; k < 7; k++) codec += (data[i + k] < 16 ? '0' : '') + data[i + k].toString(16);
    return codec;
  }
  return '';
}

function timed<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error('timeout'));
    }, ms);
    work.then(value => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error instanceof Error ? error : new Error('failed')); });
  });
}

async function readFrame(frame: KeyFrame): Promise<Uint8Array> {
  const abort = new AbortController();
  const { range } = frame;
  const headers: Record<string, string> = range
    ? { Range: `bytes=${String(range.offset)}-${String(range.offset + range.length - 1)}` } : {};
  try {
    const response = await timed(fetch(frame.url, { headers, signal: abort.signal }), FETCH_TIMEOUT, () => { abort.abort(); });
    // Without range support the answer is the whole piece of video.
    if (!response.ok || (range && response.status !== 206)) {
      abort.abort();
      throw new Error('status');
    }
    return new Uint8Array(await timed(response.arrayBuffer(), FETCH_TIMEOUT, () => { abort.abort(); }));
  } catch {
    throw new KeyFrameFetchError('key frame');
  }
}

const MEASURE_WIDTH = 320;

function barsOf(frame: VideoFrame): ReturnType<typeof measureBars> {
  const canvas = document.createElement('canvas');
  canvas.width = MEASURE_WIDTH;
  canvas.height = Math.max(1, Math.round(MEASURE_WIDTH * frame.displayHeight / frame.displayWidth));
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(frame, 0, 0, canvas.width, canvas.height);
  return measureBars(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
}

// The picture without the black bars that are part of the video.
function toPicture(frame: VideoFrame, title: TitleBars): Promise<Picture> {
  const bars = title.add(barsOf(frame));
  const left = frame.displayWidth * bars.x;
  const top = frame.displayHeight * bars.y;
  const width = frame.displayWidth - 2 * left;
  const height = frame.displayHeight - 2 * top;
  const canvas = document.createElement('canvas');
  const size = fitWithin(width, height, CONFIG.PLAYER.SEEK_PREVIEW_MAX_WIDTH, CONFIG.PLAYER.SEEK_PREVIEW_HEIGHT);
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.getContext('2d')?.drawImage(frame, left, top, width, height, 0, 0, size.width, size.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve({ url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height });
      else reject(new Error('picture'));
    }, 'image/jpeg', 0.8);
  });
}

async function decode(data: Uint8Array, title: TitleBars): Promise<Picture> {
  const codec = h264Codec(data);
  if (!codec) throw new Error('codec');
  let decoder: VideoDecoder | null = null;
  const picture = new Promise<Picture>((resolve, reject) => {
    let done = false;
    // eslint-disable-next-line compat/compat -- only offered after canDecodeKeyFrames()
    decoder = new VideoDecoder({
      output: frame => {
        if (!done) {
          done = true;
          toPicture(frame, title).then(resolve, reject);
        }
        frame.close();
      },
      error: reject,
    });
    decoder.configure({ codec, hardwareAcceleration: 'prefer-software', optimizeForLatency: true });
    // eslint-disable-next-line compat/compat -- as above
    decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data }));
    decoder.flush().then(() => { if (!done) reject(new Error('no picture')); }, reject);
  });
  const close = (): void => { if (decoder && decoder.state !== 'closed') decoder.close(); };
  try {
    return await timed(picture, 3000, close);
  } finally {
    close();
  }
}

/** A key frame as a small JPEG; the caller revokes its address. */
export async function keyFramePicture(frame: KeyFrame, title: TitleBars): Promise<Picture> {
  return decode(videoFromTs(await readFrame(frame)), title);
}

/** The key frames a title lists, or none. */
export async function loadKeyFrames(streamUrl: string): Promise<KeyFrame[]> {
  // The address may lead elsewhere, and its playlists are relative to that place.
  const master = await fetchTextResult(streamUrl, FETCH_TIMEOUT);
  const playlist = master.ok ? pickKeyFramePlaylist(master.text, master.url) : '';
  if (!playlist) return [];
  const list = await fetchTextResult(playlist, FETCH_TIMEOUT);
  return list.ok ? parseKeyFramePlaylist(list.text, list.url) : [];
}

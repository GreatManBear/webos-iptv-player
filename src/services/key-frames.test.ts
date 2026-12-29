import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canDecodeKeyFrames, h264Codec, keyFrameAt, KeyFrameFetchError, keyFramePicture, loadKeyFrames,
  parseKeyFramePlaylist, pickKeyFramePlaylist, videoFromTs,
} from './key-frames';
import { TitleBars } from '../utils/picture-fit';

const MASTER = [
  '#EXTM3U',
  '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=400000,AVERAGE-BANDWIDTH=90000,CODECS="avc1.640028",URI="k3.m3u8"',
  '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=50000,AVERAGE-BANDWIDTH=9000,CODECS="hvc1.2.4.L150.90",URI="k1.m3u8"',
  '#EXT-X-I-FRAME-STREAM-INF:AVERAGE-BANDWIDTH=20000,BANDWIDTH=100000,CODECS="avc1.640028",URI="k2.m3u8"',
].join('\n');
const LIST = [
  '#EXTM3U', '#EXT-X-I-FRAMES-ONLY',
  '#EXTINF:8,', '#EXT-X-BYTERANGE:940@188', 'a.ts',
  '#EXTINF:4.5,', '#EXT-X-BYTERANGE:376', 'a.ts',
  '#EXTINF:8,', 'b.ts',
].join('\n');

function packet(pid: number, start: boolean, payload: number[]): number[] {
  const stuffing = 184 - payload.length;
  const adaptation = stuffing ? [stuffing - 1, ...(stuffing > 1 ? [0, ...new Array<number>(stuffing - 2).fill(0xff)] : [])] : [];
  return [0x47, (start ? 0x40 : 0) | (pid >> 8), pid & 0xff, stuffing ? 0x30 : 0x10, ...adaptation, ...payload];
}
const PES = [0, 0, 1, 0xe0, 0, 0, 0x80, 0x80, 5, 1, 2, 3, 4, 5];
const SPS = [0, 0, 0, 1, 0x67, 0x64, 0, 0x28, 9];

describe('key frames', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('picks the lightest H.264 key-frame playlist', () => {
    expect(pickKeyFramePlaylist(MASTER, 'http://host/m/master.m3u8')).toBe('http://host/m/k2.m3u8');
    expect(pickKeyFramePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8', 'http://host/m')).toBe('');
  });

  it('reads times and byte ranges, and finds the frame at a time', () => {
    const frames = parseKeyFramePlaylist(LIST, 'http://host/k/k2.m3u8');
    expect(frames).toEqual([
      { start: 0, duration: 8, url: 'http://host/k/a.ts', range: { offset: 188, length: 940 } },
      { start: 8, duration: 4.5, url: 'http://host/k/a.ts', range: { offset: 1128, length: 376 } },
      { start: 12.5, duration: 8, url: 'http://host/k/b.ts', range: null },
    ]);
    expect([0, 7.9, 8, 12.4, 12.5, 20.5].map(t => keyFrameAt(frames, t)?.start)).toEqual([0, 0, 8, 8, 12.5, undefined]);
  });

  it('leaves out fragmented MP4, which it cannot read', () => {
    expect(parseKeyFramePlaylist(`#EXT-X-MAP:URI="i.mp4"\n${LIST}`, 'http://host/k')).toEqual([]);
  });

  it('takes the video out of MPEG-TS packets, past other streams', () => {
    const ts = new Uint8Array([
      ...packet(0, true, [0, 0]),
      ...packet(0x41, true, [...PES, ...SPS]),
      ...packet(0x42, true, [0, 0, 1, 0xc0, 0, 0, 0x80, 0, 0, 7]),
      ...packet(0x41, false, [8, 7, 6]),
    ]);
    const video = videoFromTs(ts);
    expect(Array.from(video)).toEqual([...SPS, 8, 7, 6]);
    expect(h264Codec(video)).toBe('avc1.640028');
    expect(h264Codec(new Uint8Array(20))).toBe('');
  });

  it('resolves the playlists against the address the title led to', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      asked.push(url);
      const response = new Response(asked.length === 1 ? MASTER : LIST);
      Object.defineProperty(response, 'url', { value: asked.length === 1 ? 'http://cdn/x/master.m3u8' : url });
      return response;
    }));
    const frames = await loadKeyFrames('http://host/movie/m1.m3u8');
    expect(asked).toEqual(['http://host/movie/m1.m3u8', 'http://cdn/x/k2.m3u8']);
    expect(frames[0].url).toBe('http://cdn/x/a.ts');
  });

  it('asks only for the frame, and tells a refusal from a bad picture', async () => {
    const frame = { start: 0, duration: 8, url: 'http://host/a.ts', range: { offset: 188, length: 940 } };
    const fetched = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', fetched);
    await expect(keyFramePicture(frame, new TitleBars())).rejects.toBeInstanceOf(KeyFrameFetchError);
    expect(fetched.mock.calls[0]).toMatchObject(['http://host/a.ts', { headers: { Range: 'bytes=188-1127' } }]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(188), { status: 206 })));
    await expect(keyFramePicture(frame, new TitleBars())).rejects.toThrow('codec');
  });

  it('is off where the browser cannot decode single frames', () => {
    expect(canDecodeKeyFrames()).toBe(false);
  });
});

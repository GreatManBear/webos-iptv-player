// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playableMaster } from './title-hls';

const MASTER = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a1",NAME="Track 1",URI="a1.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.640028,mp4a.40.2",AUDIO="a1"',
  'v1.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="avc1.640028,ec-3",AUDIO="a2"',
  '#EXT-X-SOMETHING',
  'v2.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=9000000,CODECS="hvc1.2.4.L153.B0,mp4a.40.2",AUDIO="a1"',
  'v3.m3u8',
].join('\n');

describe('playableMaster', () => {
  it('drops the variants whose sound hls.js cannot read', () => {
    const out = playableMaster(MASTER);
    expect(out).toContain('v1.m3u8');
    expect(out).toContain('v3.m3u8');
    expect(out).toContain('#EXT-X-MEDIA:TYPE=AUDIO');
    expect(out).not.toContain('ec-3');
    expect(out).not.toContain('v2.m3u8');
    expect(out).not.toContain('#EXT-X-SOMETHING');
  });

  it.each(['ac-3', 'mlpa', 'dtsc', 'fLaC'])('drops %s sound', (codec) => {
    expect(playableMaster(MASTER.replace('ec-3', codec))).not.toContain('v2.m3u8');
  });

  it('leaves the 4K variant in the same codec group as the smaller ones', () => {
    const variant = (extra: string, height: number) => `#EXT-X-STREAM-INF:BANDWIDTH=${String(height)},`
      + `CODECS="hvc1.2.4.L150.90,mp4a.40.2",${extra}RESOLUTION=1x${String(height)}\n${String(height)}.m3u8`;
    const master = (extra: string) => ['#EXTM3U', variant(extra, 2160), variant('', 1440)].join('\n');
    expect(playableMaster(master('SUPPLEMENTAL-CODECS="dvh1.08.06/db1p",'))).toBe(master(''));
    expect(playableMaster('#EXT-X-STREAM-INF:SUPPLEMENTAL-CODECS="dvh1.08.06/db1p",BANDWIDTH=1\na')).toBe('#EXT-X-STREAM-INF:BANDWIDTH=1\na');
  });

  it('keeps a master with no other sound, and a media playlist, as they are', () => {
    const only = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.640028,ec-3"\nv1.m3u8';
    const media = '#EXTM3U\n#EXTINF:8,\ns1.ts';
    expect(playableMaster(only)).toBe(only);
    expect(playableMaster(media)).toBe(media);
  });
});

describe('titleHlsConfig', () => {
  class Loader {
    load(context: { type: string }, _config: unknown, callbacks: {
      onSuccess: (response: { data: string }, stats: object, context: object, net: null) => void;
    }): void {
      callbacks.onSuccess({ data: MASTER }, {}, { url: 'http://host/a', ...context }, null);
    }
  }

  it("starts in the best picture whatever the engine's playback history says", async () => {
    vi.resetModules();
    const { titleHlsConfig } = await import('./title-hls');
    const Hls = { DefaultConfig: { loader: Loader } } as unknown as Parameters<typeof titleHlsConfig>[0];
    const config = titleHlsConfig(Hls, 0);
    expect(config.useMediaCapabilities).toBe(false);
    expect(config.abrEwmaDefaultEstimate).toBeGreaterThanOrEqual(100000000);
  });

  it('waits out a server that refuses for a while', async () => {
    vi.resetModules();
    const { titleHlsConfig } = await import('./title-hls');
    const Hls = { DefaultConfig: { loader: Loader } } as unknown as Parameters<typeof titleHlsConfig>[0];
    const config = titleHlsConfig(Hls, 0) as Record<string, { default: { errorRetry: {
      maxNumRetry: number;
      shouldRetry: (c: object, n: number, t: boolean, r: { code: number } | undefined, retry: boolean) => boolean;
    } } }>;
    for (const name of ['manifestLoadPolicy', 'playlistLoadPolicy', 'fragLoadPolicy']) {
      const retry = config[name].default.errorRetry;
      const asks = (code: number, count = 0, base = false): boolean =>
        retry.shouldRetry(retry, count, false, { code }, base);
      expect(asks(0)).toBe(true);
      expect(asks(429)).toBe(true);
      expect(asks(503, 0, true)).toBe(true);
      expect(asks(404)).toBe(false);
      expect(asks(0, retry.maxNumRetry)).toBe(false);
    }
  });

  it('starts at the resume point and filters only the master', async () => {
    vi.resetModules();
    const { titleHlsConfig } = await import('./title-hls');
    const Hls = { DefaultConfig: { loader: Loader } } as unknown as Parameters<typeof titleHlsConfig>[0];
    const config = titleHlsConfig(Hls, 90) as Record<string, unknown> & {
      pLoader: new () => Loader;
    };
    expect(config).toMatchObject({ startPosition: 90, enableWorker: true, videoPreference: { preferHDR: true } });
    expect(titleHlsConfig(Hls, 0)).not.toHaveProperty('startPosition');

    const read = (type: string): string => {
      const onSuccess = vi.fn<(response: { data: string }) => void>();
      new config.pLoader().load({ type }, {}, { onSuccess });
      return onSuccess.mock.calls[0][0].data;
    };
    expect(read('manifest')).not.toContain('ec-3');
    expect(read('level')).toContain('ec-3');
  });
});

describe('loadTitleHls', () => {
  beforeEach(() => { vi.resetModules(); });
  afterEach(() => {
    document.head.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const script = (): HTMLScriptElement => document.head.querySelector('script')!;

  it('loads the script once', async () => {
    const { loadTitleHls } = await import('./title-hls');
    const Hls = { isSupported: () => true };
    const first = loadTitleHls();
    const second = loadTitleHls();
    expect(document.head.querySelectorAll('script')).toHaveLength(1);
    vi.stubGlobal('Hls', Hls);
    script().onload!(new Event('load'));
    expect(await first).toBe(Hls);
    expect(await second).toBe(Hls);
  });

  it('reports a script that does not load and tries again next time', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { loadTitleHls } = await import('./title-hls');
    const first = loadTitleHls();
    (script().onerror as () => void)();
    await expect(first).rejects.toThrow('Failed to load hls.js');
    expect(warn.mock.calls.flat()).toContain('event=playback.title_hls.unavailable');
    document.head.innerHTML = '';
    void loadTitleHls().catch(() => {});
    expect(document.head.querySelectorAll('script')).toHaveLength(1);
  });

  it('rejects an engine without media source support', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { loadTitleHls } = await import('./title-hls');
    vi.stubGlobal('Hls', { isSupported: () => false });
    const loading = loadTitleHls();
    script().onload!(new Event('load'));
    await expect(loading).rejects.toThrow('not supported');
  });
});

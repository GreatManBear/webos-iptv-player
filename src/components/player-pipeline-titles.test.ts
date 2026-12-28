// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '../config';
import { PlayerPipeline, type PlayerPipelineOptions } from './player-pipeline';

const titles = vi.hoisted(() => ({ loadTitleHls: vi.fn<() => Promise<unknown>>() }));
vi.mock('../services/title-hls', () => ({
  loadTitleHls: titles.loadTitleHls,
  titleHlsConfig: (_Hls: unknown, startPosition: number) => ({ enableWorker: true, startPosition }),
}));
const platform = vi.hoisted(() => ({ webos: true }));
vi.mock('../utils/platform', async original => ({
  ...await original<typeof import('../utils/platform')>(),
  isWebOS: () => platform.webos,
}));

type Listener = (event: string, data?: { fatal?: boolean; type?: string; details?: string }) => void;

class FakeHls {
  static readonly Events = { MANIFEST_PARSED: 'manifest', FRAG_BUFFERED: 'fragment', ERROR: 'error' };
  static readonly ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' };
  static readonly DefaultConfig = { loader: class {} };
  static readonly instances: FakeHls[] = [];
  static isSupported = (): boolean => true;
  readonly listeners = new Map<string, Listener>();
  readonly loadSource = vi.fn();
  readonly attachMedia = vi.fn();
  readonly startLoad = vi.fn();
  readonly destroy = vi.fn();
  readonly recoverMediaError = vi.fn();
  levels = [{ videoCodec: 'avc1.640028' }, { videoCodec: 'hvc1.2.4.L153' }, { videoCodec: 'hev1.2.4.L153' }];
  readonly removeLevel = vi.fn((index: number) => { this.levels.splice(index, 1); });
  constructor(readonly config: Record<string, unknown>) { FakeHls.instances.push(this); }
  on(event: string, listener: Listener): void { this.listeners.set(event, listener); }
  mediaError(): void {
    this.listeners.get('error')!('error', { fatal: true, type: 'media', details: 'd1' });
  }
}

function setup(): { pipeline: PlayerPipeline; video: HTMLVideoElement; onError: ReturnType<typeof vi.fn> } {
  const onError = vi.fn();
  const options: PlayerPipelineOptions = {
    playbackLabel: token => `load=${String(token)}`,
    mediaState: () => '',
    isCatchup: () => false,
    headerPlayback: () => 'off',
    qualityRule: () => ({ kind: 'auto' }),
    onError,
    onAudioTracksUpdated: vi.fn(),
    onSubtitleTracksUpdated: vi.fn(),
    onPlaybackPathChange: vi.fn(),
    onManifest: vi.fn(),
  };
  const pipeline = new PlayerPipeline(options);
  const video = document.createElement('video');
  vi.spyOn(video, 'play').mockResolvedValue();
  vi.spyOn(video, 'load').mockImplementation(() => {});
  pipeline.setVideoElement(video);
  return { pipeline, video, onError };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const flags = CONFIG as { ON_AIR_ONLY: boolean };
const upstream = CONFIG.ON_AIR_ONLY;
const TITLE = 'http://host/movie/m1.m3u8';

describe('On Air titles', () => {
  beforeEach(() => {
    flags.ON_AIR_ONLY = true;
    platform.webos = true;
    titles.loadTitleHls.mockReset().mockResolvedValue(FakeHls);
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  });
  afterEach(() => {
    flags.ON_AIR_ONLY = upstream;
    FakeHls.instances.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('plays a movie through hls.js on the TV, from its resume point', async () => {
    const { pipeline, video } = setup();
    pipeline.load(TITLE, null, { direct: true, startSeconds: 90 });
    await settle();
    const hls = FakeHls.instances[0];
    expect(hls.loadSource).toHaveBeenCalledWith(TITLE);
    expect(hls.attachMedia).toHaveBeenCalledWith(video);
    expect(hls.config).toMatchObject({ startPosition: 90, enableWorker: true });
    expect(pipeline.isMseActive()).toBe(true);
    expect(video.querySelector('source')).toBeNull();
    pipeline.destroy();
    expect(hls.destroy).toHaveBeenCalled();
  });

  it("keeps live channels on the TV's own player", async () => {
    const { pipeline } = setup();
    pipeline.load('http://host/live/ch1.m3u8', null);
    await settle();
    expect(titles.loadTitleHls).not.toHaveBeenCalled();
    expect(FakeHls.instances).toHaveLength(0);
    pipeline.destroy();
  });

  it("falls back to the TV's own player without hls.js", async () => {
    titles.loadTitleHls.mockRejectedValue(new Error('e1'));
    const { pipeline, video } = setup();
    pipeline.load(TITLE, null, { direct: true });
    await settle();
    expect(FakeHls.instances).toHaveLength(0);
    expect(video.querySelector('source')?.getAttribute('src') ?? video.src).toBe(TITLE);
    expect(pipeline.isMseActive()).toBe(false);
    pipeline.destroy();
  });

  it('ignores hls.js arriving after the title was left', async () => {
    const { pipeline } = setup();
    pipeline.load(TITLE, null, { direct: true });
    pipeline.destroy();
    await settle();
    expect(FakeHls.instances).toHaveLength(0);
  });

  it('goes on with the H.264 picture after a second media error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { pipeline, onError } = setup();
    pipeline.load(TITLE, null, { direct: true });
    await settle();
    const hls = FakeHls.instances[0];
    hls.mediaError();
    expect(hls.levels).toHaveLength(3);
    expect(hls.recoverMediaError).toHaveBeenCalledOnce();
    hls.listeners.get('fragment')!('fragment');
    hls.mediaError();
    expect(hls.levels).toEqual([{ videoCodec: 'avc1.640028' }]);
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat()).toContain('event=playback.hls.hevc_dropped');
    expect(warn.mock.calls.flat()).toContain('levels=2');
    pipeline.destroy();
  });

  it('keeps a title that has only HEVC pictures', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { pipeline } = setup();
    pipeline.load(TITLE, null, { direct: true });
    await settle();
    const hls = FakeHls.instances[0];
    hls.levels = [{ videoCodec: 'hvc1.2.4.L153' }];
    hls.mediaError();
    hls.mediaError();
    expect(hls.levels).toHaveLength(1);
    pipeline.destroy();
  });
});

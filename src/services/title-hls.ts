import { getLenientLoaders } from '../utils/hls-stable-loader';
import { createLogger } from '../utils/logger';

// Movies and episodes come as HLS with separate audio whose segments differ in
// length from the video's, which the TV's own HLS player does not support. They
// play through hls.js instead, loaded when the first one opens.

type HlsType = typeof import('hls.js').default;

const log = createLogger('TitleHls');
const SCRIPT = 'js/hls.min.js';

// Enough for the 4K version, so a title starts in its best picture; the measured
// speed takes over from the first segment on.
const START_ESTIMATE = 100000000;

// The stream server answers 503 for a while when asked too fast. Its refusal lacks
// the CORS header, so it arrives here as status 0, which hls.js does not retry.
const RETRY = {
  maxNumRetry: 6,
  retryDelayMs: 1000,
  maxRetryDelayMs: 8000,
  backoff: 'exponential',
  shouldRetry: (
    config: { maxNumRetry: number } | null | undefined, count: number, _timeout: boolean,
    response: { code?: number } | undefined, retry: boolean,
  ): boolean => retry || (!!config && count < config.maxNumRetry
    && (!response?.code || response.code === 429)),
};

function patient(maxLoadTimeMs: number): object {
  return {
    default: {
      maxTimeToFirstByteMs: 10000,
      maxLoadTimeMs,
      timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
      errorRetry: RETRY,
    },
  };
}

let script: Promise<HlsType> | null = null;

export function loadTitleHls(): Promise<HlsType> {
  if (script) return script;
  script = new Promise<HlsType>((resolve, reject) => {
    const element = document.createElement('script');
    element.src = SCRIPT;
    element.async = true;
    element.onload = () => {
      const loaded = (window as unknown as { Hls?: HlsType }).Hls;
      if (loaded?.isSupported()) resolve(loaded);
      else reject(new Error('hls.js is not supported here'));
    };
    element.onerror = () => reject(new Error('Failed to load hls.js'));
    document.head.appendChild(element);
  });
  script.catch((error: unknown) => {
    script = null;
    log.warn('hls.js unavailable', 'event=playback.title_hls.unavailable', error);
  });
  return script;
}

// Often only the 4K variant names a Dolby Vision layer on top of its HDR10
// picture. hls.js then counts it as another codec, stays with the codec most
// variants share, and never goes above 1440p.
const DOLBY_LAYER = /,SUPPLEMENTAL-CODECS="[^"]*"|SUPPLEMENTAL-CODECS="[^"]*",/g;

/** Makes every picture size reachable, and keeps the variants with AAC sound
 *  when there are any: hls.js cannot read E-AC-3, TrueHD, DTS or FLAC out of
 *  the MPEG-TS segments these masters use. */
export function playableMaster(original: string): string {
  if (!original.includes('#EXT-X-STREAM-INF')) return original;
  const master = original.replace(DOLBY_LAYER, '');
  const lines = master.split(/\r?\n/);
  const plays = (line: string): boolean => {
    const codecs = /[:,]CODECS="([^"]*)"/.exec(line)?.[1] ?? '';
    return !/\b(?:ec-3|ac-3|mlpa|dts[a-z]*|flac)\b/i.test(codecs);
  };
  const isVariant = (line: string): boolean => line.startsWith('#EXT-X-STREAM-INF:');
  if (!lines.some(line => isVariant(line) && plays(line))) return master;
  const out: string[] = [];
  let drop = false;
  for (const line of lines) {
    if (isVariant(line)) drop = !plays(line);
    if (!drop) out.push(line);
    // The variant ends at its URI line.
    else if (line && !line.startsWith('#')) drop = false;
  }
  return out.join('\n');
}

/** hls.js settings for a movie or episode. */
export function titleHlsConfig(Hls: HlsType, startSeconds: number): Record<string, unknown> {
  const Base: any = getLenientLoaders(Hls).pLoader;
  class TitleLoader extends Base {
    load(context: any, config: any, callbacks: any): void {
      const onSuccess = callbacks.onSuccess;
      callbacks.onSuccess = (response: any, ...rest: unknown[]) => {
        if (context.type === 'manifest' && typeof response.data === 'string') {
          response.data = playableMaster(response.data);
        }
        onSuccess(response, ...rest);
      };
      super.load(context, config, callbacks);
    }
  }
  return {
    pLoader: TitleLoader,
    manifestLoadPolicy: patient(20000),
    playlistLoadPolicy: patient(20000),
    fragLoadPolicy: patient(120000),
    enableWorker: true,
    // The TV keeps about 40 seconds of 4K in memory: nearly all of it goes to what
    // comes next, or the engine runs into a full buffer and stops loading.
    backBufferLength: 8,
    abrEwmaDefaultEstimate: START_ESTIMATE,
    abrBandWidthUpFactor: 0.9,
    // The engine answers from past dropped frames and can call 4K "not smooth"
    // for good, though the hardware decodes it.
    useMediaCapabilities: false,
    // LG's browser does not say that its screen shows HDR.
    videoPreference: { preferHDR: true },
    ...(startSeconds > 0 ? { startPosition: startSeconds } : {}),
  };
}

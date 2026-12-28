import type HlsType from 'hls.js';
import { createLogger } from '../utils/logger';

const log = createLogger('SmoothPicture');

const CHECK_MS = 5000;
// A window with fewer frames than this (paused, starting, seeking) says nothing.
const MIN_FRAMES = 60;
const BAD_SHARE = 0.1;
const BAD_WINDOWS = 2;
const STALLS = 2;
const STALL_MEMORY_MS = 60000;
// Waiting for data right after a seek is not the picture being too heavy.
const SEEK_GRACE_MS = 10000;
const FIRST_RETRY_MS = 60000;
const LAST_RETRY_MS = 600000;

type Player = Pick<HlsType, 'levels' | 'currentLevel' | 'nextLevel' | 'loadLevel' | 'autoLevelCapping'>;

/**
 * hls.js follows the connection's speed by itself. This adds what it does not
 * know: a TV that drops frames, or a picture that keeps stopping, goes one step
 * down, and up again once it ran smoothly for a while.
 */
export class SmoothPicture {
  private timer: ReturnType<typeof setInterval> | null = null;
  private frames = -1;
  private dropped = 0;
  private bad = 0;
  private stalls: number[] = [];
  private seekedAt = -Infinity;
  private steppedAt = 0;
  private wait = FIRST_RETRY_MS;
  private raised = false;
  private readonly onSeek = (): void => { this.seekedAt = Date.now(); this.frames = -1; };

  constructor(private readonly hls: Player, private readonly video: HTMLVideoElement, private readonly label: string) {
    video.addEventListener('seeking', this.onSeek);
    this.timer = setInterval(() => { this.check(); }, CHECK_MS);
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.video.removeEventListener('seeking', this.onSeek);
  }

  /** The picture stopped for lack of data. */
  stalled(): void {
    const now = Date.now();
    if (now - this.seekedAt < SEEK_GRACE_MS) return;
    this.stalls = this.stalls.filter(at => now - at < STALL_MEMORY_MS);
    this.stalls.push(now);
    if (this.stalls.length >= STALLS) this.down('stalls');
  }

  private check(): void {
    const { video } = this;
    const quality = typeof video.getVideoPlaybackQuality === 'function' ? video.getVideoPlaybackQuality() : null;
    if (!quality || video.paused || video.seeking || document.hidden) {
      this.frames = -1;
      this.bad = 0;
      return;
    }
    const shown = quality.totalVideoFrames - this.frames;
    const lost = quality.droppedVideoFrames - this.dropped;
    const known = this.frames >= 0 && shown >= MIN_FRAMES;
    this.frames = quality.totalVideoFrames;
    this.dropped = quality.droppedVideoFrames;
    if (known) this.bad = lost > shown * BAD_SHARE ? this.bad + 1 : 0;
    if (this.bad >= BAD_WINDOWS) this.down('dropped_frames');
    else if (this.hls.autoLevelCapping >= 0 && !this.bad && Date.now() - this.steppedAt >= this.wait) this.up();
  }

  private down(reason: string): void {
    const { hls } = this;
    this.bad = 0;
    this.stalls = [];
    const playing = hls.currentLevel;
    if (playing <= 0) return;
    // Trouble again after going up: wait longer before the next try.
    if (this.raised) this.wait = Math.min(this.wait * 2, LAST_RETRY_MS);
    this.raised = false;
    this.steppedAt = Date.now();
    hls.autoLevelCapping = playing - 1;
    // Replaces what is already loaded, then leaves the choice to hls.js again.
    hls.nextLevel = playing - 1;
    hls.loadLevel = -1;
    log.info('Picture one step down', 'event=playback.quality.down', this.label, `reason=${reason}`,
      `height=${String(hls.levels[playing - 1]?.height ?? 0)}`, `retryMs=${String(this.wait)}`);
  }

  private up(): void {
    const next = this.hls.autoLevelCapping + 1;
    this.raised = true;
    this.steppedAt = Date.now();
    this.hls.autoLevelCapping = next >= this.hls.levels.length - 1 ? -1 : next;
    log.info('Picture may go up again', 'event=playback.quality.up', this.label);
  }
}

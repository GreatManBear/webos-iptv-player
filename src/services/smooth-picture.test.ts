// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SmoothPicture } from './smooth-picture';

describe('SmoothPicture', () => {
  let hls: { levels: { height: number }[]; currentLevel: number; nextLevel: number; loadLevel: number; autoLevelCapping: number };
  let video: HTMLVideoElement;
  let total: number;
  let dropped: number;
  let paused: boolean;
  let smooth: SmoothPicture;

  const run = (seconds: number, share = 0): void => {
    for (let i = 0; i < seconds; i += 5) {
      total += 120;
      dropped += 120 * share;
      vi.advanceTimersByTime(5000);
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    hls = { levels: [{ height: 480 }, { height: 1080 }, { height: 2160 }], currentLevel: 2, nextLevel: -1, loadLevel: 2, autoLevelCapping: -1 };
    video = document.createElement('video');
    total = 0;
    dropped = 0;
    paused = false;
    Object.defineProperty(video, 'paused', { get: () => paused });
    video.getVideoPlaybackQuality = () => ({ totalVideoFrames: total, droppedVideoFrames: dropped, corruptedVideoFrames: 0, creationTime: 0 });
    smooth = new SmoothPicture(hls as never, video, 'load=1');
  });
  afterEach(() => {
    smooth.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('leaves a smooth picture at its best size', () => {
    run(300, 0.02);
    expect(hls.autoLevelCapping).toBe(-1);
    expect(hls.nextLevel).toBe(-1);
  });

  it('goes one step down when frames keep dropping, and leaves the choice automatic', () => {
    run(10, 0.3);
    expect(hls.autoLevelCapping).toBe(-1);
    run(5, 0.3);
    expect(hls).toMatchObject({ autoLevelCapping: 1, nextLevel: 1, loadLevel: -1 });
  });

  it('ignores one bad moment', () => {
    run(5);
    run(5, 0.5);
    run(5);
    run(5, 0.5);
    expect(hls.autoLevelCapping).toBe(-1);
  });

  it('tries the better size again, and waits longer after it failed again', () => {
    run(15, 0.3);
    hls.currentLevel = 1;
    run(55);
    expect(hls.autoLevelCapping).toBe(1);
    run(10);
    expect(hls.autoLevelCapping).toBe(-1);
    hls.currentLevel = 2;
    run(10, 0.3);
    expect(hls.autoLevelCapping).toBe(1);
    hls.currentLevel = 1;
    run(110);
    expect(hls.autoLevelCapping).toBe(1);
    run(15);
    expect(hls.autoLevelCapping).toBe(-1);
  });

  it('goes down after repeated stalls, but not for the wait after a seek', () => {
    video.dispatchEvent(new Event('seeking'));
    smooth.stalled();
    smooth.stalled();
    expect(hls.autoLevelCapping).toBe(-1);
    vi.advanceTimersByTime(11000);
    smooth.stalled();
    vi.advanceTimersByTime(61000);
    smooth.stalled();
    expect(hls.autoLevelCapping).toBe(-1);
    smooth.stalled();
    expect(hls.autoLevelCapping).toBe(1);
  });

  it('does nothing below the lowest size, while paused, or after leaving', () => {
    hls.currentLevel = 0;
    run(20, 0.5);
    hls.currentLevel = 2;
    paused = true;
    run(20, 0.5);
    paused = false;
    smooth.destroy();
    run(20, 0.5);
    expect(hls.autoLevelCapping).toBe(-1);
  });
});

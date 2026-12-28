// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PictureInPicture } from './picture-in-picture';
import type { Player } from './player';

function setup() {
  const state = { occupied: true, live: true, preview: false, minimized: false, title: 'e1', status: 'playing' };
  const player = {
    getVideoElement: () => null, setVideoDisplay: vi.fn(), getAspectRatio: () => 'auto', onAspectRatioChange: vi.fn(),
    setMinimized: (on: boolean) => { state.minimized = on; }, isOccupied: () => state.occupied, titleId: () => state.title, playingName: () => 'Playing now',
    getLivePlaybackSnapshot: () => (state.live ? { status: state.status, failure: null } : null), isInLivePreview: () => state.preview,
    enterLivePreview: () => { state.preview = true; }, exitLivePreview: () => { state.preview = false; },
  };
  const guide: { slot: HTMLElement | null } = { slot: null };
  const onExpand = vi.fn();
  const onTitleChange = vi.fn();
  return { state, guide, onExpand, onTitleChange, pip: new PictureInPicture({ player: player as unknown as Player, onExpand, onTitleChange, getGuideSlot: () => guide.slot }) };
}

describe('PictureInPicture', () => {
  beforeEach(() => { document.body.innerHTML = ''; document.body.className = ''; });

  it('stays over every page until the full screen', () => {
    const { state, pip, onExpand } = setup();
    pip.start();
    pip.beforeViewChange('movies', 'settings');
    expect([pip.active, pip.keeps('settings'), state.minimized]).toEqual([true, true, true]);
    document.querySelector<HTMLElement>('.pip-frame')!.click();
    expect(onExpand).toHaveBeenCalledTimes(1);
    pip.beforeViewChange('settings', 'player');
    expect([pip.active, state.minimized, document.querySelector('.pip-frame')]).toEqual([false, false, null]);
  });

  it('moves to the guide’s window while the guide shows, and back to the corner', () => {
    const { state, pip, guide } = setup();
    pip.start();
    const frame = document.querySelector<HTMLElement>('.pip-frame')!;
    guide.slot = document.createElement('div');
    guide.slot.getBoundingClientRect = () => new DOMRect(24, 108, 626, 352);
    pip.beforeViewChange('movies', 'epg');
    pip.refresh();
    expect([pip.active, state.preview, pip.keeps('epg')]).toEqual([true, false, true]);
    expect([frame.style.left, frame.style.top, frame.style.width]).toEqual(['24px', '108px', '626px']);
    expect(frame.textContent).toContain('Playing now');
    guide.slot = null;
    pip.beforeViewChange('epg', 'series');
    pip.refresh();
    expect([pip.active, frame.style.left, frame.classList.contains('pip-docked')]).toEqual([true, '', false]);
  });

  it('takes the corner when the guide’s own window is left', () => {
    const { state, pip } = setup();
    state.preview = true;
    pip.moveToGuide();
    pip.beforeViewChange('epg', 'series');
    expect([pip.active, state.preview, state.minimized]).toEqual([true, false, true]);
  });

  it('goes away when playback ends, not between two episodes', () => {
    vi.useFakeTimers();
    const { state, pip, onTitleChange } = setup();
    pip.start();
    state.occupied = false;
    pip.refresh();
    state.occupied = true;
    state.title = 'e2';
    vi.runAllTimers();
    expect(pip.active).toBe(true);
    expect(onTitleChange).toHaveBeenCalledTimes(1);
    state.occupied = false;
    pip.refresh();
    vi.runAllTimers();
    expect(pip.active).toBe(false);
    vi.useRealTimers();
  });

  const rect = (left: number, top: number, width: number, height: number) => () => new DOMRect(left, top, width, height);

  function selected(place: () => DOMRect): HTMLElement {
    document.querySelector('.focused')?.remove();
    const el = document.createElement('div');
    el.className = 'focused';
    el.getBoundingClientRect = place;
    document.body.appendChild(el);
    return el;
  }

  it('moves aside when it covers the selected item, and stays there', () => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1920 });
    const { pip } = setup();
    pip.start(true);
    const frame = document.querySelector<HTMLElement>('.pip-frame')!;
    frame.getBoundingClientRect = () => new DOMRect(frame.classList.contains('pip-left') ? 40 : 1400, 770, 480, 270);
    const sideAfter = (place: () => DOMRect): boolean => {
      selected(place);
      pip.follow(false);
      vi.runAllTimers();
      return frame.classList.contains('pip-left');
    };
    expect(sideAfter(rect(80, 700, 220, 330))).toBe(false);
    expect(sideAfter(rect(1500, 700, 220, 330))).toBe(true);
    expect(sideAfter(rect(1000, 700, 220, 330))).toBe(true);
    expect(sideAfter(rect(80, 700, 220, 330))).toBe(false);
    // The right end of a channel's row says little; its name is on the left.
    expect(sideAfter(rect(395, 800, 1500, 80))).toBe(false);
    vi.useRealTimers();
  });

  it('says how to get back only when Back does that', () => {
    vi.useFakeTimers();
    const { pip } = setup();
    pip.start(true);
    expect([pip.fresh, !!document.querySelector('.pip-hint')]).toEqual([true, true]);
    pip.follow(false);
    expect(document.querySelector('.pip-hint')).toBeNull();
    pip.follow(true);
    expect(document.querySelector('.pip-hint')).not.toBeNull();
    pip.end();
    expect(pip.fresh).toBe(false);
    vi.useRealTimers();
  });

  it('says when the channel in the corner loads or fails', () => {
    const { state, pip } = setup();
    pip.start();
    expect(document.querySelector('.pip-message')).toBeNull();
    for (const status of ['loading', 'error']) {
      state.status = status;
      pip.refresh();
      expect(document.querySelector('.pip-message')?.textContent).toBeTruthy();
    }
  });
});

import { t } from '../i18n';
import { html } from '../utils/dom';
import { createLogger } from '../utils/logger';
import { morph } from '../utils/morph';
import { nowPlayingBar } from './now-playing-bar';
import type { Player } from './player';
import { PlayerPresentation } from './player-presentation';

const log = createLogger('PictureInPicture');
// Rows and pages have scrolled to their place by then.
const SETTLE_MS = 300;
// Covering less than this of the selected item is no trouble.
const COVERED_SHARE = 0.1;

interface PictureInPictureOptions {
  player: Player;
  /** The guide's picture window while the guide shows: the small picture goes there. */
  getGuideSlot: () => HTMLElement | null;
  /** The small picture was chosen: fill the screen. */
  onExpand: () => void;
  /** Another title plays in the corner, or none does. */
  onTitleChange: () => void;
}

/** What plays goes on in a corner while the viewer browses. */
export class PictureInPicture {
  private readonly presentation: PlayerPresentation;
  private frame: HTMLElement | null = null;
  private shown = false;
  private title = '';
  private hint = false;
  private settling: ReturnType<typeof setTimeout> | null = null;
  /** Nothing was pressed since the picture became small: Back undoes just that. */
  fresh = false;
  // The guide shows the channel in its own window; leaving it brings the corner back.
  private inGuide = false;

  constructor(private readonly options: PictureInPictureOptions) {
    const { player } = options;
    this.presentation = new PlayerPresentation(
      () => player.getVideoElement(),
      () => this.frame,
      rect => { player.setVideoDisplay(rect); },
      () => player.getAspectRatio(),
    );
    player.onAspectRatioChange(() => { if (this.shown) this.presentation.refresh(); });
  }

  /** The picture is in the corner. */
  get active(): boolean {
    return this.shown;
  }

  /** Playback outlives leaving `view`. */
  keeps(view: string): boolean {
    return this.shown || (this.inGuide && view === 'epg');
  }

  start(fresh = false): void {
    log.info('Picture in picture on', 'event=pip.start');
    this.shown = true;
    this.fresh = fresh;
    this.hint = fresh;
    this.inGuide = false;
    this.options.player.setMinimized(true);
    this.title = this.options.player.titleId();
    if (!this.frame) {
      this.frame = document.createElement('div');
      this.frame.className = 'pip-frame';
      this.frame.setAttribute('data-self-activate', '');
      this.frame.addEventListener('click', () => { this.options.onExpand(); });
    }
    document.body.appendChild(this.frame);
    this.frame.classList.remove('pip-left');
    this.dock();
    this.paint();
    document.body.classList.add('pip-on');
    this.presentation.showPreview();
  }

  private get docked(): boolean {
    return !!this.frame?.classList.contains('pip-docked');
  }

  // Over the guide's window while the guide shows, else in the corner.
  private dock(): void {
    const { frame } = this;
    if (!frame) return;
    const box = this.options.getGuideSlot()?.getBoundingClientRect();
    const docked = !!box && box.width > 0 && box.height > 0;
    frame.classList.toggle('pip-docked', docked);
    for (const side of ['left', 'top', 'width', 'height'] as const) frame.style[side] = docked ? `${String(box[side])}px` : '';
  }

  /** The guide's window has the channel. */
  moveToGuide(): void {
    if (this.shown) this.end();
    this.inGuide = true;
  }

  beforeViewChange(from: string, to: string): void {
    const { player } = this.options;
    if (to === 'player') {
      this.end();
      return;
    }
    if (this.inGuide && from === 'epg' && to !== 'epg') {
      this.inGuide = false;
      if (!player.isInLivePreview() || !player.isOccupied()) return;
      player.setMinimized(true);
      player.exitLivePreview();
      this.start();
    }
  }

  /** Playback changed, or the page around the picture did. */
  refresh(): void {
    if (!this.shown) return;
    this.dock();
    this.paint();
    this.presentation.refresh();
    const { player } = this.options;
    if (player.isOccupied() && player.titleId() === this.title) return;
    // The next episode starts within the same turn.
    setTimeout(() => {
      if (!this.shown) return;
      const title = player.titleId();
      if (!player.isOccupied()) this.end();
      if (title === this.title) return;
      this.title = title;
      this.options.onTitleChange();
    }, 0);
  }

  /** After a key or a page change: `hint` tells that Back fills the screen. */
  follow(hint: boolean): void {
    if (!this.shown) return;
    if (this.hint !== hint) {
      this.hint = hint;
      this.paint();
    }
    if (this.settling !== null) clearTimeout(this.settling);
    this.settling = setTimeout(() => {
      this.settling = null;
      this.uncover();
    }, SETTLE_MS);
  }

  // The selected item must stay in sight: the picture goes to the other side.
  private uncover(): void {
    const { frame } = this;
    if (!this.shown || !frame || this.docked) return;
    const box = frame.getBoundingClientRect();
    const leftSide = frame.classList.contains('pip-left');
    const other = window.innerWidth - box.right;
    const covers = (left: number): boolean => Array.from(document.querySelectorAll('.focused, :focus')).some((el) => {
      if (el === document.body || frame.contains(el)) return false;
      const item = el.getBoundingClientRect();
      const width = Math.min(item.right, left + box.width) - Math.max(item.left, left);
      const height = Math.min(item.bottom, box.bottom) - Math.max(item.top, box.top);
      if (width <= 0 || height <= 0) return false;
      // A row across the page starts with its name: only its right end may be covered.
      if (item.width > 2 * box.width) return left < window.innerWidth / 2;
      return width * height > item.width * item.height * COVERED_SHARE;
    });
    if (!covers(box.left) || covers(other)) return;
    frame.classList.toggle('pip-left', !leftSide);
    this.presentation.refresh();
  }

  private paint(): void {
    if (!this.frame) return;
    const live = this.options.player.getLivePlaybackSnapshot();
    const message = live?.status === 'error' ? live.failure ?? t('player.streamError')
      : live?.status === 'loading' ? t('common.loading')
      : live?.status === 'buffering' ? t('preview.connecting') : '';
    morph(this.frame, html`
      ${message ? html`<div class="pip-message">${message}</div>` : ''}
      ${this.docked ? nowPlayingBar(this.options.player.playingName(), live?.channel ?? null) : ''}
      ${this.hint ? html`<div class="pip-hint"><span class="edit-key key-back">${t('common.back')}</span>${t('preview.fullScreen')}</div>` : ''}`);
  }

  end(): void {
    this.inGuide = false;
    if (!this.shown) return;
    log.info('Picture in picture off', 'event=pip.end');
    this.shown = false;
    this.fresh = false;
    if (this.settling !== null) clearTimeout(this.settling);
    this.settling = null;
    this.options.player.setMinimized(false);
    document.body.classList.remove('pip-on');
    this.frame?.remove();
    this.presentation.showFullscreen();
  }
}

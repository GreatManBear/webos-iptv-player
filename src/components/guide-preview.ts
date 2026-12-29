import type { ChannelScope, LivePlaybackSnapshot } from '../types';
import { PlaylistService } from '../services/playlist-service';
import { channelExactStreamIdentity } from '../utils/channel';
import type { Player } from './player';
import { PlayerPresentation } from './player-presentation';

interface GuidePreviewOptions {
  player: Player;
  getCurrentView: () => string;
  /** The window in the guide the picture shows through. */
  getSlot: () => HTMLElement | null;
  showPlayer: () => void;
  /** The small picture, moved to the window. */
  smallPicture: () => LivePlaybackSnapshot | null;
  replaceSmallPicture: () => void;
  /** What the window says, or whether it is open, may have changed. */
  onChange: () => void;
}

/** The guide's picture window: OK on a channel plays it there, OK again fills the screen. */
export class GuidePreview {
  private readonly presentation: PlayerPresentation;
  private placed = false;

  constructor(private readonly options: GuidePreviewOptions) {
    this.presentation = new PlayerPresentation(
      () => options.player.getVideoElement(),
      () => options.getSlot(),
      rect => { options.player.setVideoDisplay(rect); },
      () => options.player.getAspectRatio(),
    );
    options.player.onAspectRatioChange(() => { if (this.placed) this.presentation.refresh(); });
  }

  /** What plays in the window; null while it is empty. */
  get state(): LivePlaybackSnapshot | null {
    const { player } = this.options;
    if (this.options.getCurrentView() !== 'epg') return null;
    return player.isInLivePreview() ? player.getLivePlaybackSnapshot() : this.options.smallPicture();
  }

  /** The channel in the window fills the screen; false when none plays there. */
  open(): boolean {
    if (!this.state) return false;
    this.options.showPlayer();
    this.options.player.showOSD();
    return true;
  }

  select(index: number, scope: ChannelScope | null): void {
    const channel = PlaylistService.getByIndex(index);
    if (!channel) return;
    const { player } = this.options;
    const current = this.state;
    if (current && current.status !== 'error'
        && channelExactStreamIdentity(current.channel) === channelExactStreamIdentity(channel)) {
      this.open();
      return;
    }
    this.options.replaceSmallPicture();
    player.enterLivePreview();
    // The guide is watched with sound, as on the full screen.
    player.play(index, undefined, scope);
    this.refresh();
  }

  /** Keeps the channel on the full screen for the window; false when none plays. */
  keepPlaying(): boolean {
    const { player } = this.options;
    if (!player.getLivePlaybackSnapshot()) return false;
    player.enterLivePreview();
    return true;
  }

  refresh(): void {
    const show = !!this.state && this.options.player.isInLivePreview();
    // Drawn first: the picture is placed where the window then is.
    this.options.onChange();
    if (show) {
      this.placed = true;
      this.presentation.showPreview();
    } else if (this.placed) {
      this.placed = false;
      this.presentation.showFullscreen();
    }
  }

  refreshLayout(): void {
    if (this.placed) this.presentation.refresh();
  }
}

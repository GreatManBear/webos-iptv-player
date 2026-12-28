import type { Action, CatchupInfo, Channel, PlaylistEntry, SeriesItem, VodItem } from '../types';
import { t } from '../i18n';
import { Focus, type FocusScope } from '../navigation/focus-scope';
import { SpatialNav } from '../navigation/spatial-nav';
import { EpgService } from '../services/epg-service';
import { isOnAirAccount, OnAirAccount } from '../services/onair-account';
import { RecentlyWatchedService, type RecentlyWatchedItem } from '../services/recently-watched';
import { recentTitles, type RecentTitle } from '../services/recent-titles';
import { html, inShownView, type Safe } from '../utils/dom';
import { createLogger } from '../utils/logger';
import { morph } from '../utils/morph';
import { getProgress } from '../utils/time';
import { PosterTiles } from './poster-tiles';
import { liveSource, programTitle, programView } from './program-translation';

const log = createLogger('Recent');

const NOW_PLAYING_REFRESH_MS = 60000;

export interface RecentHandlers {
  onRevealTabBar: () => void;
  onBack: () => void;
  onPlayChannel: (index: number, catchup?: CatchupInfo) => void;
  onOpenMovie: (account: PlaylistEntry, vod: VodItem) => void;
  onOpenSeries: (account: PlaylistEntry, series: SeriesItem) => void;
}

/** The Recent section: what the profile watched last, newest first. */
export class Recent {
  readonly focusScope: FocusScope;
  private readonly nav: SpatialNav;
  private readonly posters: PosterTiles;
  private account: PlaylistEntry | null = null;
  private titles: RecentTitle[] = [];
  private channels: RecentlyWatchedItem[] = [];
  private loading = false;
  private generation = 0;
  private clock: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly container: HTMLElement, private readonly handlers: RecentHandlers) {
    this.posters = new PosterTiles(container);
    this.focusScope = Focus.register({
      id: 'view.recent',
      root: container,
      leaveFor: { up: 'tabbar' },
      defaultKey: () => {
        const el = this.nav.focused;
        return el && container.contains(el) ? el.dataset.key ?? null : null;
      },
    });
    this.nav = new SpatialNav(container, undefined, { scope: this.focusScope });
    container.setAttribute('data-self-activate', '');
    container.addEventListener('click', (e: MouseEvent) => {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-focusable]');
      if (!el || !container.contains(el)) return;
      this.nav.focus(el, 'pointer');
      this.select();
    });
  }

  /** Shows what is known at once, then what other devices added since. */
  open(account: PlaylistEntry | null, takeFocus = true): void {
    if (account?.id !== this.account?.id) this.nav.resetRecovery();
    this.account = account;
    const generation = ++this.generation;
    this.loading = !!account && isOnAirAccount(account);
    this.render();
    if (takeFocus) this.keepFocus();
    if (!account || !this.loading) return;
    OnAirAccount.refreshRecent(account).catch((err: unknown) => {
      log.warn('Recent titles not refreshed', 'event=recent.refresh.failed', err);
    }).then(() => {
      if (generation !== this.generation) return;
      this.loading = false;
      this.render();
      if (Focus.owner() === this.focusScope) this.keepFocus();
    }, () => undefined);
  }

  refresh(): void {
    this.render();
    if (Focus.owner() === this.focusScope) this.keepFocus();
  }

  /** The keys come back from the tab bar. */
  resumeFocus(): void {
    this.keepFocus();
  }

  handleAction(action: Action): void {
    switch (action) {
      case 'up':
        if (!this.nav.move('up')) this.handlers.onRevealTabBar();
        break;
      case 'down':
      case 'left':
      case 'right':
        this.nav.move(action);
        break;
      case 'select':
        this.select();
        break;
      case 'back':
        this.handlers.onBack();
        break;
      default:
        break;
    }
  }

  private keepFocus(): void {
    const el = this.nav.focused;
    if (el && this.container.contains(el)) this.nav.focus(el);
    else this.nav.focusFirst();
  }

  private select(): void {
    const el = this.nav.focused;
    const account = this.account;
    if (!el || !this.container.contains(el) || !account) return;
    const key = el.dataset.key;
    const title = this.titles.find(item => titleKey(item) === key);
    if (title?.kind === 'vod') {
      this.handlers.onOpenMovie(account, {
        accountId: account.id, streamId: title.id, name: title.name, poster: title.poster,
        rating: '', categoryId: '', containerExtension: title.ext,
      });
      return;
    }
    if (title) {
      this.handlers.onOpenSeries(account, {
        accountId: account.id, seriesId: title.id, name: title.name, poster: title.poster,
        rating: '', categoryId: '',
      });
      return;
    }
    const channel = this.channels.find(item => channelKey(item) === key);
    if (!channel) return;
    if (channel.kind === 'live') {
      this.handlers.onPlayChannel(channel.channelIndex);
      return;
    }
    RecentlyWatchedService.catchupInfo(channel).then((info) => {
      if (info) this.handlers.onPlayChannel(channel.channelIndex, info);
      else this.render();
    }, (err: unknown) => log.warn('Recent recording not opened', 'event=recent.catchup.failed', err));
  }

  private render(): void {
    this.titles = this.account ? recentTitles(this.account) : [];
    this.channels = this.account ? RecentlyWatchedService.getItems(this.account.id) : [];
    const shows = this.titles.filter(item => item.kind === 'series');
    const movies = this.titles.filter(item => item.kind === 'vod');
    const rails = [
      { key: 'series', title: t('nav.tvShows'), at: shows[0]?.updatedAt, tiles: shows.map(item => this.titleTile(item)) },
      { key: 'movies', title: t('nav.movies'), at: movies[0]?.updatedAt, tiles: movies.map(item => this.titleTile(item)) },
      { key: 'live', title: t('settings.channels'), at: 0, tiles: this.channels.map(item => this.channelTile(item)) },
    ].filter(rail => rail.tiles.length).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    morph(this.container, html`
      <div class="search-view recent-view">
        ${rails.map(rail => html`
          <div class="catalog-rail" data-key="rail:${rail.key}" data-nav-container data-nav-enter="last-focused"
               data-nav-leave-left="" data-nav-leave-right="">
            <h2 class="catalog-rail-title">${rail.title}</h2>
            <div class="catalog-rail-track" data-edge-scroll>${rail.tiles}</div>
          </div>`)}
        ${rails.length ? '' : html`<div class="catalog-hint">${
          t(this.loading ? 'common.loading' : 'recent.empty')}</div>`}
      </div>
    `);
    this.tick();
  }

  // Programs end while the page is open.
  private tick(): void {
    if (this.clock !== null) clearTimeout(this.clock);
    this.clock = !this.channels.some(item => item.kind === 'live') ? null : setTimeout(() => {
      if (inShownView(this.container)) this.refresh();
      else this.tick();
    }, NOW_PLAYING_REFRESH_MS);
  }

  private titleTile(item: RecentTitle): Safe {
    const place = item.watched ? t('catalog.watched')
      : item.season && item.episode ? `S${String(item.season)} E${String(item.episode)}` : '';
    const percent = Math.round(item.progress * 100);
    return html`
      <div class="catalog-tile" data-focusable data-key="${titleKey(item)}">
        <div class="catalog-poster-wrap">${this.posters.cell(item.name, item.poster)}${percent ? html`
          <div class="catalog-progress"><div class="catalog-progress-fill" style="width:${String(percent)}%"></div></div>` : ''}</div>
        <div class="catalog-tile-name">${item.name}</div>
        <div class="catalog-tile-sub">${place}</div>
      </div>`;
  }

  private channelTile(item: RecentlyWatchedItem): Safe {
    if (item.kind === 'live') return this.liveTile(item.channel, channelKey(item));
    const program = item.progress.title;
    return html`
      <div class="catalog-tile search-channel-tile" data-focusable data-key="${channelKey(item)}">
        <div class="catalog-poster-wrap">${this.posters.cell(item.channel.name, item.channel.logo, 'logo')}</div>
        <div class="catalog-tile-name">${program || item.channel.name}</div>
        <div class="catalog-tile-sub">${program ? item.channel.name : ''}</div>
      </div>`;
  }

  /** A channel, with what is on it now. */
  private liveTile(channel: Channel, key: string): Safe {
    const epgId = EpgService.findChannelId(channel, true);
    const now = epgId ? EpgService.getNowPlaying(epgId) : null;
    const percent = now ? Math.round(getProgress(now.start, now.stop) * 100) : 0;
    return html`
      <div class="catalog-tile search-channel-tile" data-focusable data-key="${key}">
        <div class="catalog-poster-wrap">${this.posters.cell(channel.name, channel.logo, 'logo')}${now ? html`
          <div class="catalog-progress"><div class="catalog-progress-fill" style="width:${String(percent)}%"></div></div>` : ''}</div>
        <div class="catalog-tile-name">${channel.name}</div>
        <div class="catalog-tile-sub">${now ? programTitle(programView(liveSource(channel), now)) : ''}</div>
      </div>`;
  }
}

function titleKey(item: RecentTitle): string {
  return `${item.kind}:${item.id}`;
}

function channelKey(item: RecentlyWatchedItem): string {
  return item.kind === 'live' ? `live:${String(item.channelIndex)}`
    : `catchup:${String(item.channelIndex)}:${String(item.progress.progStart)}`;
}

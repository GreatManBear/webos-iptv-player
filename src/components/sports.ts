import type { Action, PlaylistEntry, VodItem } from '../types';
import { t } from '../i18n';
import { Focus, type FocusScope } from '../navigation/focus-scope';
import type { ScopeId } from '../navigation/scope-ids';
import { SpatialNav } from '../navigation/spatial-nav';
import { isOnAirAccount } from '../services/onair-account';
import type { OnAirGame, OnAirReplaySport } from '../services/onair-bridge';
import { gameChannels, isLiveGame, knownGames, loadReplays, refreshGames, type GameChannel, type GameSport } from '../services/onair-sports';
import { html, inShownView, type Safe } from '../utils/dom';
import { createLogger } from '../utils/logger';
import { morph } from '../utils/morph';
import { displayDayKey, formatDayLabel, formatTime } from '../utils/time';
import { liveBadge } from './live-badge';
import { PosterTiles } from './poster-tiles';
import { showToast } from './toast';

const log = createLogger('Sports');
const HALF_DAY_MS = 12 * 60 * 60 * 1000;
// Scores and starts while the page stays open.
const GAMES_REFRESH_MS = 90 * 1000;

interface SportsHandlers {
  onRevealTabBar: () => void;
  onBack: () => void;
}

abstract class SportsPage {
  readonly focusScope: FocusScope;
  protected readonly nav: SpatialNav;
  protected readonly posters: PosterTiles;
  protected account: PlaylistEntry | null = null;
  protected loading = false;
  private generation = 0;

  constructor(protected readonly container: HTMLElement, id: ScopeId, private readonly base: SportsHandlers) {
    this.posters = new PosterTiles(container);
    this.focusScope = Focus.register({
      id,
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
      this.select(el.dataset.key ?? '');
    });
  }

  protected abstract load(account: PlaylistEntry): Promise<void>;
  protected abstract render(): void;
  protected abstract select(key: string): void;

  /** Shows what is known at once, then what the service has now. */
  open(account: PlaylistEntry | null, takeFocus = true): void {
    if (account?.id !== this.account?.id) this.nav.resetRecovery();
    this.account = account && isOnAirAccount(account) ? account : null;
    const generation = ++this.generation;
    this.loading = !!this.account;
    this.render();
    if (takeFocus) this.resumeFocus();
    if (!this.account) return;
    this.load(this.account).catch((err: unknown) => {
      log.warn('Sports not loaded', 'event=onair.sports.failed', err);
    }).then(() => {
      if (generation !== this.generation) return;
      this.loading = false;
      this.refresh();
    }, () => undefined);
  }

  resumeFocus(): void {
    const el = this.nav.focused;
    if (el && this.container.contains(el)) this.nav.focus(el);
    else this.nav.focusFirst();
  }

  handleAction(action: Action): void {
    switch (action) {
      case 'up':
        if (!this.nav.move('up')) this.base.onRevealTabBar();
        break;
      case 'down':
      case 'left':
      case 'right':
        this.nav.move(action);
        break;
      case 'select': {
        const el = this.nav.focused;
        if (el && this.container.contains(el)) this.select(el.dataset.key ?? '');
        break;
      }
      case 'back':
        this.base.onBack();
        break;
      default:
        break;
    }
  }

  protected refresh(): void {
    this.render();
    if (Focus.owner() === this.focusScope) this.resumeFocus();
  }

  protected hint(empty: string): Safe {
    return html`<div class="catalog-hint">${this.loading ? t('common.loading') : empty}</div>`;
  }

  protected logo(name: string, logo: string, className: string): Safe {
    return html`<span class="catalog-poster-wrap ${className}">${this.posters.cell(name, logo)}</span>`;
  }
}

export interface SportsLiveHandlers extends SportsHandlers {
  onPlayChannel: (channel: GameChannel) => void;
}

/** Sports Live: the games on now, then every sport's, with the channels that show them. */
export class SportsLive extends SportsPage {
  private sports: GameSport[] = [];
  private readonly shown = new Map<string, OnAirGame>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly picker = new GameChannelPicker();

  constructor(container: HTMLElement, private readonly handlers: SportsLiveHandlers) {
    super(container, 'view.sports-live', handlers);
  }

  open(account: PlaylistEntry | null, takeFocus = true): void {
    this.sports = account ? knownGames(account) : [];
    super.open(account, takeFocus);
  }

  closePicker(): void {
    this.picker.close();
  }

  protected async load(account: PlaylistEntry): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.account && !document.hidden && inShownView(this.container)) {
        this.load(this.account).then(() => { this.refresh(); }, () => undefined);
      }
    }, GAMES_REFRESH_MS);
    const sports = await refreshGames(account);
    if (this.account?.id === account.id) this.sports = sports;
  }

  protected render(): void {
    const now = Date.now();
    this.shown.clear();
    const live = this.sports.reduce<OnAirGame[]>((all, sport) => all.concat(sport.games.filter(game => isLiveGame(game, now))), []);
    const rails = [{ id: 'live', name: t('sports.liveNow'), games: live }, ...this.sports]
      .filter(rail => rail.games.length);
    morph(this.container, html`
      <div class="search-view recent-view sports-view">
        ${rails.map(rail => html`
          <div class="catalog-rail" data-key="rail:${rail.id}" data-nav-container data-nav-enter="last-focused"
               data-nav-leave-left="" data-nav-leave-right="">
            <h2 class="catalog-rail-title">${rail.name}</h2>
            <div class="catalog-rail-track" data-edge-scroll>${rail.games.map(game => this.card(rail.id, game, now))}</div>
          </div>`)}
        ${rails.length ? '' : this.hint(t('sports.noGames'))}
      </div>
    `);
  }

  private card(rail: string, game: OnAirGame, now: number): Safe {
    const key = `game:${rail}:${game.id}`;
    this.shown.set(key, game);
    const live = isLiveGame(game, now);
    const [a, b] = game.teams;
    const scored = live && !!a?.score && !!b?.score;
    return html`
      <div class="catalog-tile game-card" data-focusable data-key="${key}">
        <div class="catalog-poster-wrap game-picture">${game.picture ? this.posters.cell('', game.picture) : ''}</div>
        <div class="game-front">
          ${a && b ? html`
            <div class="game-team">${this.logo(a.name, a.logo, 'game-logo')}<span class="game-name">${a.name}</span></div>
            <div class="game-score">${scored ? `${a.score} – ${b.score}` : 'vs'}</div>
            <div class="game-team">${this.logo(b.name, b.logo, 'game-logo')}<span class="game-name">${b.name}</span></div>`
          : html`<div class="game-title">${game.name || a?.name || ''}</div>`}
        </div>
        <div class="game-when">${live ? liveBadge() : startLabel(game.startsAt, now)}</div>
      </div>`;
  }

  protected select(key: string): void {
    const game = this.shown.get(key);
    if (!game) return;
    const channels = gameChannels(game);
    if (!channels.length) {
      showToast(t('sports.noChannel'));
      return;
    }
    if (channels.length === 1) {
      this.handlers.onPlayChannel(channels[0]);
      return;
    }
    const title = game.teams.length > 1 ? game.teams.map(team => team.name).join(' – ') : game.name;
    this.picker.open(title, channels, (channel) => { this.handlers.onPlayChannel(channel); });
  }
}

function startLabel(startsAt: number, now: number): string {
  if (!startsAt) return '';
  const start = new Date(startsAt);
  const time = formatTime(start);
  if (displayDayKey(start) === displayDayKey(new Date(now))) return time;
  const day = formatDayLabel(start);
  return `${day.weekday} ${day.date}, ${time}`;
}

/** Which channel to watch a game on. */
class GameChannelPicker {
  private el: HTMLElement | null = null;
  private scope: FocusScope | null = null;
  private channels: GameChannel[] = [];
  private title = '';
  private index = 0;
  private done: ((channel: GameChannel) => void) | null = null;

  open(title: string, channels: GameChannel[], done: (channel: GameChannel) => void): void {
    this.close();
    this.title = title;
    this.channels = channels;
    this.index = 0;
    this.done = done;
    if (!this.scope) {
      this.scope = Focus.register({
        id: 'prompt.game-channels',
        root: () => this.el,
        restrict: 'self-only',
        onAction: (action) => { this.handleAction(action); },
        defaultKey: () => `gc:${String(this.index)}`,
      });
    }
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.className = 'confirmation-prompt game-channels';
      this.el.setAttribute('data-self-activate', '');
      const hit = (e: Event): number => Number((e.target as HTMLElement).closest<HTMLElement>('[data-channel]')?.dataset.channel ?? -1);
      this.el.addEventListener('nav:hover', (e) => {
        const index = hit(e);
        if (index >= 0) this.moveTo(index, 'pointer');
      });
      this.el.addEventListener('click', (e) => {
        const index = hit(e);
        if (index >= 0) this.choose(index);
        else if (e.target === this.el) this.close();
      });
    }
    document.body.appendChild(this.el);
    this.el.classList.remove('hidden');
    this.render();
    Focus.push(this.scope);
    this.moveTo(0, 'key');
  }

  close(): void {
    if (!this.done) return;
    this.done = null;
    this.el?.classList.add('hidden');
    if (this.scope) Focus.pop(this.scope);
  }

  private choose(index: number): void {
    const done = this.done;
    const channel = this.channels[index];
    this.close();
    if (channel) done?.(channel);
  }

  private handleAction(action: Action): void {
    if (action === 'up') this.moveTo(Math.max(0, this.index - 1), 'key');
    else if (action === 'down') this.moveTo(Math.min(this.channels.length - 1, this.index + 1), 'key');
    else if (action === 'select') this.choose(this.index);
    else if (action === 'back') this.close();
  }

  private moveTo(index: number, via: 'key' | 'pointer'): void {
    this.index = index;
    this.scope?.focus(`gc:${String(index)}`, via);
    Focus.flush();
  }

  private render(): void {
    morph(this.el!, html`
      <div class="game-channels-dialog">
        <h2 class="game-channels-title">${this.title}</h2>
        <div class="game-channels-sub">${t('sports.chooseChannel')}</div>
        <div class="game-channels-list">${this.channels.map((item, i) => html`
          <button class="game-channel" data-focusable data-key="gc:${String(i)}" data-channel="${String(i)}">${item.name}</button>`)}</div>
      </div>
    `);
  }
}

export interface SportsReplaysHandlers extends SportsHandlers {
  onOpenReplay: (account: PlaylistEntry, replay: VodItem) => void;
}

/** Sports VOD: past games by date, of all sports or one. */
export class SportsReplays extends SportsPage {
  private sports: OnAirReplaySport[] = [];
  private sport = '';

  constructor(container: HTMLElement, private readonly handlers: SportsReplaysHandlers) {
    super(container, 'view.sports-replays', handlers);
  }

  protected async load(account: PlaylistEntry): Promise<void> {
    const sports = await loadReplays(account);
    if (this.account?.id !== account.id) return;
    this.sports = sports;
    if (!sports.some(sport => sport.id === this.sport)) this.sport = '';
  }

  private get list(): OnAirReplaySport['replays'] {
    return this.sports.find(sport => sport.id === this.sport)?.replays ?? [];
  }

  protected render(): void {
    let day = '';
    const rows = this.list.map((replay) => {
      // Dates come as midnight UTC: noon falls on the same day everywhere.
      const label = formatDayLabel(new Date(replay.at + HALF_DAY_MS));
      const date = replay.at ? `${label.weekday}, ${label.date}` : '';
      const head = date !== day;
      day = date;
      return html`
        ${head ? html`<h2 class="replay-day" data-key="day:${date}">${date}</h2>` : ''}
        <div class="replay-row" data-focusable data-key="replay:${replay.id}">
          ${this.logo(replay.name, replay.logo, 'replay-logo')}
          <span class="replay-name">${replay.name}</span>
        </div>`;
    });
    morph(this.container, html`
      <div class="search-view recent-view sports-view">
        ${this.sports.length ? html`
          <div class="sports-filter" data-key="filter" data-nav-container data-nav-enter="last-focused"
               data-nav-leave-left="" data-nav-leave-right="">${this.sports.map(sport => html`
            <button class="sports-chip ${sport.id === this.sport ? 'active' : ''}" data-focusable
                    data-key="sport:${sport.id}">${sport.name || t('sports.all')}</button>`)}</div>` : ''}
        <div class="replay-list">${rows}</div>
        ${rows.length ? '' : this.hint(t('sports.noReplays'))}
      </div>
    `);
  }

  protected select(key: string): void {
    if (key.indexOf('sport:') === 0) {
      this.sport = key.slice('sport:'.length);
      this.refresh();
      return;
    }
    const replay = this.list.find(item => `replay:${item.id}` === key);
    if (!replay || !this.account) return;
    this.handlers.onOpenReplay(this.account, {
      accountId: this.account.id, streamId: replay.id, name: replay.name, poster: replay.logo,
      rating: '', categoryId: this.sport, containerExtension: 'm3u8',
    });
  }
}

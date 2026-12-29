import type { Action, NumberEvent } from '../types';
import { t } from '../i18n';
import { Focus, Tier, type FocusScope, type Via } from '../navigation/focus-scope';
import { html, raw } from '../utils/dom';
import { morph } from '../utils/morph';
import { BACK_ICON } from './icons';

interface ChannelKeypadOptions {
  /** The name of the channel with this number, or null when there is none. */
  nameOf: (number: number) => string | null;
  /** The largest channel number. */
  max: () => number;
  onGo: (number: number) => void;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'erase', '0', 'go'];
const COLUMNS = 3;

/** Number keys on the screen, for remotes without any. */
export class ChannelKeypad {
  private el: HTMLElement | null = null;
  private scope: FocusScope | null = null;
  private digits = '';
  private focused = 0;

  constructor(private readonly options: ChannelKeypadOptions) {}

  get visible(): boolean {
    return !!this.el && !this.el.classList.contains('hidden');
  }

  show(): void {
    if (!this.scope) {
      this.scope = Focus.register({
        id: 'guide.keypad',
        root: () => this.el,
        restrict: 'self-only',
        tier: Tier.overlay,
        onAction: (action, event) => { this.handleAction(action, event); },
        defaultKey: () => KEYS[this.focused],
      });
    }
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.className = 'channel-keypad';
      this.el.setAttribute('data-self-activate', '');
      this.el.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        const key = target.closest<HTMLElement>('[data-keypad]')?.dataset.keypad;
        if (key) {
          this.focused = KEYS.indexOf(key);
          this.press(key);
        } else if (!target.closest('.channel-keypad-panel')) this.hide();
      });
      this.el.addEventListener('nav:hover', (e) => {
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-keypad]')?.dataset.keypad;
        if (key) this.moveTo(KEYS.indexOf(key), 'pointer');
      });
    }
    this.digits = '';
    this.focused = 0;
    document.body.appendChild(this.el);
    this.el.classList.remove('hidden');
    this.render();
    Focus.push(this.scope);
    this.moveTo(0, 'key');
  }

  hide(): void {
    if (!this.visible) return;
    this.el?.classList.add('hidden');
    if (this.scope) Focus.pop(this.scope);
  }

  private handleAction(action: Action, event?: NumberEvent): void {
    const column = this.focused % COLUMNS;
    switch (action) {
      case 'left': if (column > 0) this.moveTo(this.focused - 1, 'key'); break;
      case 'right': if (column < COLUMNS - 1) this.moveTo(this.focused + 1, 'key'); break;
      case 'up': if (this.focused >= COLUMNS) this.moveTo(this.focused - COLUMNS, 'key'); break;
      case 'down': if (this.focused + COLUMNS < KEYS.length) this.moveTo(this.focused + COLUMNS, 'key'); break;
      case 'select': this.press(KEYS[this.focused]); break;
      case 'back': this.hide(); break;
      case 'number_input': {
        const digit = event?.digits?.slice(-1);
        if (!digit) break;
        this.press(digit);
        // OK then goes there.
        this.moveTo(KEYS.indexOf('go'), 'key');
        break;
      }
    }
  }

  private press(key: string): void {
    if (key === 'go') {
      const number = this.number();
      if (this.options.nameOf(number) === null) return;
      this.hide();
      this.options.onGo(number);
      return;
    }
    if (key === 'erase') this.digits = this.digits.slice(0, -1);
    else if (this.digits.length < String(this.options.max()).length) this.digits = `${this.digits}${key}`.replace(/^0+/, '');
    this.render();
  }

  private number(): number {
    return parseInt(this.digits, 10) || 0;
  }

  private moveTo(index: number, via: Via): void {
    this.focused = index;
    this.scope?.focus(KEYS[index], via);
    Focus.flush();
  }

  private render(): void {
    if (!this.el) return;
    const name = this.digits ? this.options.nameOf(this.number()) : null;
    morph(this.el, html`
      <div class="channel-keypad-panel" role="dialog" aria-label="${t('epg.goToChannel')}">
        <div class="channel-keypad-title">${t('epg.goToChannel')}</div>
        <div class="channel-keypad-digits">${this.digits || '–'}</div>
        <div class="channel-keypad-name">${this.digits ? name ?? t('epg.noSuchChannel') : ''}</div>
        <div class="channel-keypad-keys">
          ${KEYS.map(key => html`
            <button type="button" class="channel-keypad-key${key === 'go' ? ' is-go' : ''}${key === 'go' && name === null ? ' is-off' : ''}"
              data-focusable data-key="${key}" data-keypad="${key}"
              aria-label="${key === 'erase' ? t('epg.eraseDigit') : key === 'go' ? t('epg.go') : key}">${
                key === 'erase' ? raw(BACK_ICON) : key === 'go' ? t('epg.go') : key}</button>`)}
        </div>
      </div>`);
  }
}

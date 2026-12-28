import type { Action } from '../types';
import { t } from '../i18n';
import { Focus, type FocusScope, type Via } from '../navigation/focus-scope';
import type { OnAirProfile } from '../services/onair-bridge';
import { firstLetter, profileColor } from '../utils/avatar';
import { html, raw } from '../utils/dom';
import { morph } from '../utils/morph';
import { loadProfilePhotos, profilePhoto } from './profile-photo';

/** "Who's watching?": the profiles of an account in one row. */
export class ProfilePicker {
  private el: HTMLElement | null = null;
  private profiles: OnAirProfile[] = [];
  private index = 0;
  private scope: FocusScope | null = null;
  private done: ((profile: number | null) => void) | null = null;

  get visible(): boolean {
    return this.done !== null;
  }

  /** Resolves with the chosen profile number, or null on Back. */
  choose(profiles: OnAirProfile[], current: number): Promise<number | null> {
    this.finish(null);
    this.profiles = profiles;
    this.index = Math.max(0, profiles.findIndex(p => p.number === current));
    if (!this.scope) {
      this.scope = Focus.register({
        id: 'prompt.profiles',
        root: () => this.el,
        restrict: 'self-only',
        onAction: action => this.handleAction(action),
        defaultKey: () => this.key(),
      });
    }
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.className = 'confirmation-prompt profile-picker';
      this.el.setAttribute('data-self-activate', '');
      this.bindEvents();
    }
    document.body.appendChild(this.el);
    this.el.classList.remove('hidden');
    this.render();
    Focus.push(this.scope);
    this.moveTo(this.index, 'key');
    loadProfilePhotos(profiles.map(p => p.photo), () => { if (this.visible) this.render(); });
    return new Promise((resolve) => { this.done = resolve; });
  }

  private handleAction(action: Action): void {
    if (action === 'left') this.moveTo(Math.max(0, this.index - 1), 'key');
    else if (action === 'right') this.moveTo(Math.min(this.profiles.length - 1, this.index + 1), 'key');
    else if (action === 'select') this.finish(this.profiles[this.index].number);
    else if (action === 'back') this.finish(null);
  }

  private key(): string {
    return `profile:${String(this.index)}`;
  }

  private moveTo(index: number, via: Via): void {
    this.index = index;
    this.scope?.focus(this.key(), via);
    Focus.flush();
  }

  private finish(profile: number | null): void {
    const done = this.done;
    if (!done) return;
    this.done = null;
    this.el?.classList.add('hidden');
    if (this.scope) Focus.pop(this.scope);
    done(profile);
  }

  private render(): void {
    morph(this.el!, html`
      <div class="profile-dialog">
        <h2 class="profile-title">${t('profiles.title')}</h2>
        <div class="profile-row">${this.profiles.map((p, i) => html`
          <button class="profile-tile" data-focusable data-key="profile:${String(i)}" data-profile="${String(i)}">
            <span class="profile-avatar" style="${raw(`background:${profileColor(p.number)}`)}">${firstLetter(p.name)}${profilePhoto(p.photo)}</span>
            <span class="profile-name">${p.name}</span>
          </button>`)}</div>
      </div>
    `);
  }

  private bindEvents(): void {
    const hit = (event: Event): number => {
      const tile = (event.target as HTMLElement).closest<HTMLElement>('[data-profile]');
      return tile ? Number(tile.dataset.profile) : -1;
    };
    this.el!.addEventListener('nav:hover', (event) => {
      const index = hit(event);
      if (index >= 0) this.moveTo(index, 'pointer');
    });
    this.el!.addEventListener('click', (event) => {
      const index = hit(event);
      if (index >= 0) this.finish(this.profiles[index].number);
    });
  }
}

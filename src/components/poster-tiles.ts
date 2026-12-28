import { CONFIG } from '../config';
import { LOGO_MARK } from '../services/poster-shrink';
import { loadSmallPoster, smallPoster } from '../services/poster-thumbs';
import { posterThumbnailUrl } from '../utils/artwork';
import { html, type Safe } from '../utils/dom';

export class PosterTiles {
  private readonly failed = new Set<string>();
  private onScreen: IntersectionObserver | null = null;
  private readonly asked = new WeakMap<Element, string>();

  constructor(private readonly container: HTMLElement, onFallback?: (poster: string) => void) {
    container.addEventListener('error', event => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || !img.classList.contains('catalog-poster')
        || !img.closest('.catalog-poster-wrap')) return;
      const original = img.dataset.posterOriginal;
      if (!original) {
        img.style.display = 'none';
        return;
      }
      img.removeAttribute('data-poster-original');
      img.src = original;
      this.failed.add(original);
      if (this.failed.size > CONFIG.XTREAM.ART_CACHE_MAX_ITEMS) {
        // A re-render must not switch a mounted original back to a failed thumbnail.
        const tiles = container.querySelectorAll('.catalog-poster-wrap img.catalog-poster');
        const mounted = new Set(Array.from(tiles, tile => tile.getAttribute('src')));
        this.failed.forEach(url => {
          if (this.failed.size > CONFIG.XTREAM.ART_CACHE_MAX_ITEMS && !mounted.has(url)) {
            this.failed.delete(url);
          }
        });
      }
      onFallback?.(original);
    }, true);
    if (CONFIG.ON_AIR_ONLY) this.shrinkPosters();
  }

  url(poster: string): string {
    return this.failed.has(poster) ? poster : posterThumbnailUrl(poster);
  }

  cell(name: string, poster: string, kind: 'poster' | 'logo' = 'poster'): Safe {
    if (!poster) return html`<div class="catalog-poster catalog-poster-empty">${name.charAt(0)}</div>`;
    const look = poster.endsWith(LOGO_MARK) ? 'catalog-poster catalog-poster-logo' : 'catalog-poster';
    const small = this.shrinks(poster, kind) ? smallPoster(poster) : undefined;
    if (!small && this.shrinks(poster, kind)) {
      return html`<img class="${look}" alt="" data-poster-wait="${poster}">`;
    }
    const src = small ?? (kind === 'logo' ? poster : this.url(poster));
    const fallback = src === poster ? '' : html` data-poster-original="${poster}"`;
    return html`<img class="${look}" src="${src}" alt="" loading="lazy"${fallback}>`;
  }

  private shrinks(poster: string, kind: 'poster' | 'logo'): boolean {
    return CONFIG.ON_AIR_ONLY && kind === 'poster' && /^https?:/.test(poster) && !this.failed.has(poster);
  }

  // Every waiting tile gets its small copy, those on screen first.
  private shrinkPosters(): void {
    if (typeof IntersectionObserver !== 'undefined') {
      this.onScreen = new IntersectionObserver((entries) => {
        for (const { isIntersecting, target } of entries) {
          if (isIntersecting) this.fillPoster(target.getAttribute('data-poster-wait'), true);
        }
      });
    }
    new MutationObserver(() => {
      const waiting = Array.from(this.container.querySelectorAll('img[data-poster-wait]'));
      for (const img of waiting) {
        const poster = img.getAttribute('data-poster-wait')!;
        if (this.asked.get(img) === poster) continue;
        this.asked.set(img, poster);
        this.fillPoster(poster, false);
        // Observing it again reports it again, also for its next poster.
        this.onScreen?.unobserve(img);
        this.onScreen?.observe(img);
      }
    }).observe(this.container, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-poster-wait'] });
  }

  private fillPoster(poster: string | null, urgent: boolean): void {
    if (!poster) return;
    void loadSmallPoster(poster, urgent).then((src) => {
      if (src === poster) this.failed.add(poster);
      const waiting = Array.from(this.container.querySelectorAll<HTMLImageElement>('img[data-poster-wait]'));
      for (const img of waiting) {
        if (img.dataset.posterWait !== poster) continue;
        // What the next render writes for it.
        img.removeAttribute('data-poster-wait');
        if (src !== poster) img.setAttribute('data-poster-original', poster);
        img.src = src;
      }
    });
  }
}

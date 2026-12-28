import { LOGO_MARK } from '../services/poster-shrink';
import { loadSmallPoster } from '../services/poster-thumbs';
import { html, type Safe } from '../utils/dom';

// Address of a profile's photo -> its small copy, '' when it cannot be shown.
const ready = new Map<string, string>();

/** The photo over the profile's letter; nothing until it has loaded. */
export function profilePhoto(photo: string | undefined): Safe | '' {
  const src = photo && ready.get(photo);
  return src ? html`<img class="profile-photo" src="${src}" alt="">` : '';
}

/** Makes the small copies, telling `shown` after each one that can be shown. */
export function loadProfilePhotos(photos: Array<string | undefined>, shown: () => void): void {
  for (const photo of photos) {
    if (!photo || ready.has(photo)) continue;
    // Its see-through parts stay: the profile's color shows there.
    void loadSmallPoster(photo + LOGO_MARK, true).then((src) => {
      const img = new Image();
      img.onload = () => { ready.set(photo, src); shown(); };
      // The letter stays.
      img.onerror = () => { ready.set(photo, ''); };
      img.src = src;
    });
  }
}

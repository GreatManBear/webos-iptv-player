import { t } from '../i18n';
import { EpgService } from '../services/epg-service';
import { PlaylistService } from '../services/playlist-service';
import type { Channel } from '../types';
import { html, type Safe } from '../utils/dom';
import { liveSource, programView } from './program-translation';

/** Under the guide's picture: what is on in it, whatever the rows point at. */
export function nowPlayingBar(title: string, channel: Channel | null): Safe {
  const epgId = channel && EpgService.findChannelId(channel, true);
  const programme = epgId ? EpgService.getNowPlaying(epgId) : null;
  const program = channel && programme ? programView(liveSource(channel), programme).title : '';
  const index = channel ? PlaylistService.channels.indexOf(channel) : -1;
  return html`
    <div class="epg-playing">
      <div class="epg-playing-label"><i></i>${t('epg.nowPlaying')}</div>
      <div class="epg-playing-name">${index < 0 ? '' : html`<span class="epg-playing-number">${String(index + 1)}</span>`}${title}</div>
      ${program ? html`<div class="epg-playing-program">${program}</div>` : ''}
    </div>`;
}

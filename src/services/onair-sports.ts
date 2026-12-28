// On Air Hub's sports: the games with the channels that show them, and the
// replays, which play as movies with marked ids.
import type { Channel, PlaylistEntry } from '../types';
import { createLogger } from '../utils/logger';
import { loadOnAirGames, loadOnAirReplays, onAirChannelId, type OnAirGame, type OnAirReplaySport } from './onair-bridge';
import { PlaylistService } from './playlist-service';

const log = createLogger('Sports');
// Scores and new games; a visit sooner than this shows what is known.
const GAMES_LIFE_MS = 60 * 1000;

export interface GameSport { id: string; name: string; games: OnAirGame[] }

/** A channel that shows a game; `index` is its place in the list, -1 for one not listed. */
export interface GameChannel { name: string; index: number; channel: Channel }

let games: { account: string; at: number; sports: GameSport[] } | null = null;

export function isLiveGame(game: OnAirGame, now = Date.now()): boolean {
  return !game.ended && game.startsAt > 0 && game.startsAt <= now;
}

export function knownGames(account: PlaylistEntry): GameSport[] {
  return games?.account === account.id ? games.sports : [];
}

export async function refreshGames(account: PlaylistEntry): Promise<GameSport[]> {
  if (games?.account === account.id && Date.now() - games.at < GAMES_LIFE_MS) return games.sports;
  const login = { username: account.xtream!.username, password: account.xtream!.password };
  const sports = (await loadOnAirGames(login))
    .map(sport => ({
      id: sport.id,
      name: sport.name,
      games: sport.games.filter(game => !game.ended).sort((a, b) => a.startsAt - b.startsAt),
    }))
    .filter(sport => sport.games.length);
  games = { account: account.id, at: Date.now(), sports };
  log.debug('Games loaded', 'event=onair.games.loaded', `count=${String(sports.reduce((n, s) => n + s.games.length, 0))}`);
  return sports;
}

export function loadReplays(account: PlaylistEntry): Promise<OnAirReplaySport[]> {
  return loadOnAirReplays({ username: account.xtream!.username, password: account.xtream!.password });
}

// The game's own channel, then English ones, then the rest as the service has them.
function channelRank(game: OnAirGame, id: string, name: string): number {
  const text = name.toLowerCase();
  const words = game.teams.reduce<string[]>((all, team) => all.concat(team.name.toLowerCase().split(/\s+/)), []);
  if (words.some(word => word.length > 3 && text.includes(word))) return 0;
  return /\b(us|usa|uk|ca)\b/.test(text) || /\.(us|uk|ca)$/i.test(id) ? 1 : 2;
}

/** The channels of a game, those in the channel list first. */
export function gameChannels(game: OnAirGame): GameChannel[] {
  const listed = new Map<string, { index: number; channel: Channel }>();
  let sample: { id: string; channel: Channel } | null = null;
  PlaylistService.channels.forEach((channel, index) => {
    const id = onAirChannelId(channel.url);
    if (!id) return;
    if (!listed.has(id)) listed.set(id, { index, channel });
    sample = sample ?? { id, channel };
  });
  const from = sample as { id: string; channel: Channel } | null;
  const found: GameChannel[] = [];
  const extra: GameChannel[] = [];
  const seen = new Set<string>();
  const ranked = game.channels.map((item, at) => {
    const own = listed.get(item.id);
    return { ...item, at, rank: channelRank(game, item.id, own ? own.channel.name : item.name) };
  }).sort((a, b) => a.rank - b.rank || a.at - b.at);
  for (const { id, name } of ranked) {
    if (seen.has(id)) continue;
    seen.add(id);
    const own = listed.get(id);
    if (own) found.push({ name: own.channel.name, ...own });
    else if (from) {
      // The same address as any other channel's, with this one's id.
      const at = from.channel.url.lastIndexOf(encodeURIComponent(from.id));
      if (at < 0) continue;
      const url = from.channel.url.slice(0, at) + encodeURIComponent(id) + from.channel.url.slice(at + encodeURIComponent(from.id).length);
      extra.push({
        name: name || id, index: -1,
        channel: { ...from.channel, id, name: name || id, logo: '', url, sourceName: undefined, channelNumber: undefined, catchupStreamId: undefined },
      });
    }
  }
  return found.concat(extra);
}

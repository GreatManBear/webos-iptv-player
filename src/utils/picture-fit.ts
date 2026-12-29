// Black bars that are part of a picture, and the box a picture gets.

/** The share of the height (or width) one bar takes; there is one on each side. */
export interface Bars { x: number; y: number }

const NO_BARS: Bars = { x: 0, y: 0 };
const DARK = 30;           // of 255; black after video compression
const STRAY_SHARE = 0.01;  // bright specks a black line may hold
const LEAST_BAR = 0.02;    // a thinner edge is no bar
const WIDEST = 2.8;        // beyond any film, so the scene itself is dark
const NARROWEST = 1.2;

/** The bars around an RGBA picture, or null when it is too dark to tell. */
export function measureBars(data: ArrayLike<number>, width: number, height: number): Bars | null {
  const dark = (x: number, y: number): boolean => {
    const at = (y * width + x) * 4;
    return data[at] <= DARK && data[at + 1] <= DARK && data[at + 2] <= DARK;
  };
  const black = (length: number, isDark: (i: number) => boolean): boolean => {
    let stray = 0;
    for (let i = 0; i < length; i++) if (!isDark(i) && ++stray > length * STRAY_SHARE) return false;
    return true;
  };
  // Bars come in pairs: a dark sky above a bright street is none.
  const pair = (lines: number, length: number, isDark: (line: number, i: number) => boolean): number | null => {
    for (let n = 0; n < lines / 2; n++) {
      if (black(length, i => isDark(n, i)) && black(length, i => isDark(lines - 1 - n, i))) continue;
      // One line more: the soft edge of a bar would show as a dark rim.
      return n / lines < LEAST_BAR ? 0 : (n + 1) / lines;
    }
    return null;
  };
  const y = pair(height, width, (line, i) => dark(i, line));
  const x = pair(width, height, (line, i) => dark(line, i));
  if (x === null || y === null) return null;
  const aspect = (width * (1 - 2 * x)) / (height * (1 - 2 * y));
  return aspect > WIDEST || aspect < NARROWEST ? null : { x, y };
}

/** One title's bars. The most common ones win, so that a dark scene or a
 *  full-height studio logo does not change the shape of every picture. */
export class TitleBars {
  private readonly seen: { bars: Bars; count: number }[] = [];
  private best: { bars: Bars; count: number } | null = null;

  add(bars: Bars | null): Bars {
    if (bars) {
      let same = this.seen.find(s => Math.abs(s.bars.x - bars.x) < LEAST_BAR && Math.abs(s.bars.y - bars.y) < LEAST_BAR);
      if (!same) this.seen.push(same = { bars, count: 0 });
      same.count++;
      const { best } = this;
      // As many of each: the one with bars, as logos come without.
      if (!best || same.count > best.count
          || (same.count === best.count && bars.x + bars.y > best.bars.x + best.bars.y)) this.best = same;
    }
    return this.best?.bars ?? NO_BARS;
  }
}

/** The largest size of a picture's shape within a box. */
export function fitWithin(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  if (!(width > 0 && height > 0)) return { width: Math.round(maxHeight * 16 / 9), height: maxHeight };
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

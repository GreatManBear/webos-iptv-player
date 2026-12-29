import { describe, expect, it } from 'vitest';
import { fitWithin, measureBars, TitleBars } from './picture-fit';

// A picture of one color with black bars of the given thickness, in pixels.
function picture(width: number, height: number, bar: { x?: number; y?: number; top?: number } = {}, level = 120): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const { x = 0, y = 0, top = y } = bar;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const inside = row >= top && row < height - y && col >= x && col < width - x;
      data.fill(inside ? level : 12, (row * width + col) * 4, (row * width + col) * 4 + 3);
    }
  }
  return data;
}

describe('picture fit', () => {
  it('finds the bars above and below a wide film, and beside an old show', () => {
    expect(measureBars(picture(160, 90, { y: 11 }), 160, 90)).toEqual({ x: 0, y: 12 / 90 });
    expect(measureBars(picture(160, 90, { x: 20 }), 160, 90)).toEqual({ x: 21 / 160, y: 0 });
    expect(measureBars(picture(160, 90), 160, 90)).toEqual({ x: 0, y: 0 });
  });

  it('takes a dark sky or a thin edge for no bar, and a black picture for unknown', () => {
    expect(measureBars(picture(160, 90, { y: 0, top: 30 }), 160, 90)).toEqual({ x: 0, y: 0 });
    expect(measureBars(picture(160, 90, { y: 1 }), 160, 90)).toEqual({ x: 0, y: 0 });
    expect(measureBars(picture(160, 90, {}, 10), 160, 90)).toBeNull();
    // Only a strip of light in a dark scene.
    expect(measureBars(picture(160, 90, { y: 40 }), 160, 90)).toBeNull();
  });

  it('keeps the shape most of a title has', () => {
    const title = new TitleBars();
    const film = { x: 0, y: 0.12 };
    expect(title.add(null)).toEqual({ x: 0, y: 0 });
    title.add({ x: 0, y: 0 }); // the studio's logo
    expect(title.add(film)).toEqual(film);
    title.add(film);
    expect(title.add({ x: 0, y: 0 })).toEqual(film);
    expect(title.add(null)).toEqual(film);
  });

  it('fits any shape in the box', () => {
    expect(fitWithin(1920, 1080, 440, 180)).toEqual({ width: 320, height: 180 });
    expect(fitWithin(3840, 1600, 440, 180)).toEqual({ width: 432, height: 180 });
    expect(fitWithin(2560, 720, 440, 180)).toEqual({ width: 440, height: 124 });
    expect(fitWithin(640, 480, 440, 180)).toEqual({ width: 240, height: 180 });
    expect(fitWithin(0, 0, 440, 180)).toEqual({ width: 320, height: 180 });
  });
});

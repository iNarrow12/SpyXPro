/* Grid packing for the meeting stage: picks the column count + 16:9 tile
   size that fit the measured stage area without overflow. */

export const GAP = 12;
export const TILE_RATIO = 16 / 9;
export const MOBILE_BREAKPOINT = 640;

export type Grid = { cols: number; tileW: number; tileH: number };

/** Picks columns + 16:9 tile size that fit the measured stage without overflow. */
export function computeGrid(count: number, w: number, h: number): Grid {
  if (count <= 0 || w <= 0 || h <= 0) return { cols: 1, tileW: 0, tileH: 0 };
  const candidates =
    w < MOBILE_BREAKPOINT
      ? count <= 2
        ? [1]
        : [2]
      : Array.from({ length: Math.min(count, 4) }, (_, i) => i + 1);
  let best = { cols: 1, tileW: 0, tileH: 0, area: 0 };
  for (const cols of candidates) {
    const rows = Math.ceil(count / cols);
    const cellW = (w - GAP * (cols - 1)) / cols;
    const cellH = (h - GAP * (rows - 1)) / rows;
    if (cellW <= 0 || cellH <= 0) continue;
    const tw = Math.min(cellW, cellH * TILE_RATIO);
    const th = tw / TILE_RATIO;
    const area = tw * th;
    if (area > best.area) {
      best = { cols, tileW: Math.floor(tw), tileH: Math.floor(th), area };
    }
  }
  return { cols: best.cols, tileW: best.tileW, tileH: best.tileH };
}

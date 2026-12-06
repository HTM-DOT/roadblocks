// Pure 32×32 pixel helpers for the T-Shirt Designer. Values: 0 = transparent, n = BRICK_PALETTE[n - 1].
import { BRICK_PALETTE } from '../engine/avatar';

export const TS = 32;

/** 4-way flood fill in place; returns true if anything changed. */
export function floodFill(px: number[], start: number, color: number): boolean {
  if (start < 0 || start >= TS * TS || px[start] === color) return false;
  const target = px[start];
  const stack = [start];
  while (stack.length) {
    const i = stack.pop()!;
    if (px[i] !== target) continue;
    px[i] = color;
    const c = i % TS;
    if (c > 0) stack.push(i - 1);
    if (c < TS - 1) stack.push(i + 1);
    if (i >= TS) stack.push(i - TS);
    if (i < TS * (TS - 1)) stack.push(i + TS);
  }
  return true;
}

export function flipH(px: number[]): number[] {
  return px.map((_, i) => px[i - (i % TS) + (TS - 1 - (i % TS))]);
}

export function flipV(px: number[]): number[] {
  return px.map((_, i) => px[(TS - 1 - Math.floor(i / TS)) * TS + (i % TS)]);
}

/** Shift with wrap-around. */
export function shift(px: number[], dx: number, dy: number): number[] {
  return px.map((_, i) => {
    const c = ((((i % TS) - dx) % TS) + TS) % TS;
    const r = (((Math.floor(i / TS) - dy) % TS) + TS) % TS;
    return px[r * TS + c];
  });
}

/** Map TS×TS RGBA bytes to palette values; alpha < 128 becomes transparent. */
export function quantizeRGBA(data: ArrayLike<number>): number[] {
  const pal = BRICK_PALETTE.map((s) => s.rgb.map((v) => v * 255));
  const out = new Array<number>(TS * TS).fill(0);
  for (let i = 0; i < TS * TS; i++) {
    if (data[i * 4 + 3] < 128) continue;
    let best = 0;
    let bestD = Infinity;
    for (let p = 0; p < pal.length; p++) {
      const dr = data[i * 4] - pal[p][0];
      const dg = data[i * 4 + 1] - pal[p][1];
      const db = data[i * 4 + 2] - pal[p][2];
      const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
      if (d < bestD) { bestD = d; best = p; }
    }
    out[i] = best + 1;
  }
  return out;
}

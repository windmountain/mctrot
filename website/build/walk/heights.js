// The height of the ground anywhere, from a grid of heights in centimetres, row
// by row, as island.mjs bakes it.
export function createHeights({ x, y, cell, cols, rows, heights }) {
  return (px, py) => {
    const u = Math.max(0, Math.min(cols - 1.001, (px - x) / cell));
    const v = Math.max(0, Math.min(rows - 1.001, (py - y) / cell));
    const [c, r] = [Math.floor(u), Math.floor(v)];
    const [fu, fv] = [u - c, v - r];
    const i = r * cols + c;
    const [a, b, d, e] = [heights[i], heights[i + 1], heights[i + cols], heights[i + cols + 1]];
    return (fu + fv <= 1 ? a + (b - a) * fu + (d - a) * fv : e + (d - e) * (1 - fu) + (b - e) * (1 - fv)) / 100;
  };
}

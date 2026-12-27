// The minimap: a tall map in the corner, turned so that up is the way the
// camera looks. Streets, the route, the next McDonald's, and the trotter.
import { nextStop } from "./walk.js";

export const MAP = {
  // Zooms, nearest first: m from the middle to either side. The page's CSS
  // sets how tall. A wider one needs more `pad` below and more roads in bake.mjs.
  zooms: [60, 90, 130, 190],
  block: "#17181b",
  street: "#4a4c52",
  route: "#ffd100",
  store: "#da291c",
  rim: "#0b0c10",
};
const DETAIL = 2; // px per metre in the drawing it's cut from
const TAU = 2 * Math.PI;

// Metres east and north of the middle, to metres right and down on the map.
export function turned(east, north, heading) {
  const [s, c] = [Math.sin(heading), Math.cos(heading)];
  return [east * c - north * s, -(east * s + north * c)];
}

// Something past the rim waits on it, in the right direction. The rim is a
// rectangle, given as half its width and half its height.
export function onRim([x, y], [w, h]) {
  const over = Math.max(Math.abs(x) / w, Math.abs(y) / h, 1);
  return [x / over, y / over];
}

// What createMinimap needs: paint() draws the streets and the route onto a
// canvas in metres, right and down from the trotter; next() is the next stop.

// For the island: the tiles' streets, and the way the trotter came.
export const islandMap = (island, walk) => ({
  next: (walker) => nextStop(walk, walker),
  paint(g, walker) {
    island.paintStreets(g, walker, MAP.street);
    g.strokeStyle = MAP.route;
    g.lineWidth = 5;
    g.lineJoin = g.lineCap = "round";
    g.beginPath();
    for (const [x, n, , s] of walk.path) {
      if (s > walker.s) break;
      if (s > walker.s - 1500) g.lineTo(x - walker.x, walker.n - n);
    }
    g.lineTo(0, 0);
    g.stroke();
  },
});

// For the one stretch: all of it, drawn once, north up.
export function stretchMap(slice) {
  const pad = 370; // m, past the corners of the map
  const xs = slice.path.map((p) => p[0]);
  const ns = slice.path.map((p) => p[1]);
  const west = Math.min(...xs) - pad;
  const north = Math.max(...ns) + pad;
  const sheet = document.createElement("canvas");
  sheet.width = Math.ceil((Math.max(...xs) + pad - west) * DETAIL);
  sheet.height = Math.ceil((north - Math.min(...ns) + pad) * DETAIL);
  const g = sheet.getContext("2d");
  g.scale(DETAIL, DETAIL);
  g.translate(-west, north);
  g.scale(1, -1);
  g.fillStyle = MAP.street;
  for (const rings of slice.roads) {
    g.beginPath();
    for (const r of rings) {
      for (let i = 0; i < r.length; i += 2) g.lineTo(r[i], r[i + 1]);
      g.closePath();
    }
    g.fill("evenodd");
  }
  g.strokeStyle = MAP.route;
  g.lineWidth = 5;
  g.lineJoin = g.lineCap = "round";
  g.beginPath();
  for (const [x, n] of slice.path) g.lineTo(x, n);
  g.stroke();
  return {
    next: (walker) => nextStop(slice, walker),
    paint: (g, { x, n }) => g.drawImage(sheet, west - x, n - north, sheet.width / DETAIL, sheet.height / DETAIL),
  };
}

export function createMinimap(map, canvas) {
  const g = canvas.getContext("2d");

  // walker: from walkerAt. heading: the way the camera looks, in radians
  // clockwise from north. across: one of MAP.zooms.
  return (walker, heading, across) => {
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    const density = Math.min(devicePixelRatio, 3);
    const px = [Math.round(width * density), Math.round(height * density)];
    if (canvas.width !== px[0] || canvas.height !== px[1]) [canvas.width, canvas.height] = px;
    const rim = [width / 2 - 9, height / 2 - 9]; // room for a marker to sit on the edge
    const frame = [-rim[0], -rim[1], 2 * rim[0], 2 * rim[1]];
    const scale = rim[0] / across;
    const place = (x, n) => turned((x - walker.x) * scale, (n - walker.n) * scale, heading);

    g.setTransform(density, 0, 0, density, 0, 0);
    g.clearRect(0, 0, width, height);
    g.translate(width / 2, height / 2);

    g.save();
    g.beginPath();
    g.rect(...frame);
    g.fillStyle = MAP.block;
    g.fill();
    g.clip();
    g.rotate(-heading);
    g.scale(scale, scale);
    map.paint(g, walker);
    g.restore();

    g.lineWidth = 3;
    g.strokeStyle = MAP.rim;
    g.strokeRect(...frame);

    const stop = map.next(walker);
    if (stop) {
      const [x, y] = onRim(place(...stop.at), rim);
      g.beginPath();
      g.arc(x, y, 5.5, 0, TAU);
      g.fillStyle = MAP.store;
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = MAP.route;
      g.stroke();
    }

    // The trotter: an arrow, pointing the way the trotter faces.
    g.rotate(Math.atan2(walker.dir[0], walker.dir[1]) - heading);
    g.beginPath();
    g.moveTo(0, -8);
    g.lineTo(6, 6.5);
    g.lineTo(0, 3);
    g.lineTo(-6, 6.5);
    g.closePath();
    g.fillStyle = "#fff";
    g.fill();
    g.lineWidth = 1.5;
    g.strokeStyle = MAP.rim;
    g.stroke();
  };
}

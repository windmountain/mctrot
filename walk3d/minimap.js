// The minimap: a tall map in the corner, Manhattan's north always up: uptown,
// 29° east of true north. Only the arrow turns. Streets, the route, the next
// McDonald's, and the trotter.
import { nextStop } from "./walk.js";

export const MAP = {
  // Zooms, nearest first: m from the middle to either side. The page's CSS
  // sets how tall. The last shows the whole island.
  zooms: [60, 90, 130, 190, 300, 470, 750, 1200, 1900, 3000, 4700, 7300],
  tiles: 190, // the widest that the tiles near the trotter fill; past it, a picture
  block: "#17181b",
  water: "#0b0c10", // in the picture; and anywhere that isn't Manhattan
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

// For the island: the tiles' streets, and the way: all of a planned walk's
// that's near, but of a real one only what the trotter has done lately.
const PIECE = 100; // points of the path to a piece
const BEHIND = 1500; // m, up close; zoomed out, it's everything so far
// picture: from streetPicture(), for the wide zooms.
export function islandMap(island, walk, picture) {
  const pieces = [];
  for (let i = 0; walk.planned && i + 1 < walk.path.length; i += PIECE) {
    const points = walk.path.slice(i, i + PIECE + 1);
    const [xs, ns] = [0, 1].map((k) => points.map((p) => p[k]));
    pieces.push({ points, west: Math.min(...xs), east: Math.max(...xs), south: Math.min(...ns), north: Math.max(...ns) });
  }
  return {
    next: (walker) => nextStop(walk, walker),
    // across: one of MAP.zooms. scale: px per metre.
    paint(g, walker, across = MAP.zooms[0], scale = 1) {
      const { x, n, s } = walker;
      const wide = across > MAP.tiles;
      const near = Math.max(400, across * 2); // past the corners of the map
      const skip = Math.max(1, Math.floor(0.75 / scale)); // points are 2 m apart: no need for several to a pixel
      if (wide) picture(g, walker, near, scale);
      else island.paintStreets(g, walker, MAP.street);
      g.strokeStyle = MAP.route;
      g.lineWidth = Math.max(5, 2 / scale);
      g.lineJoin = g.lineCap = "round";
      g.beginPath();
      if (walk.planned) {
        for (const p of pieces) {
          if (p.west > x + near || p.east < x - near || p.south > n + near || p.north < n - near) continue;
          p.points.forEach((q, i) => {
            if (i === 0) g.moveTo(q[0] - x, n - q[1]);
            else if (i % skip === 0 || i === p.points.length - 1) g.lineTo(q[0] - x, n - q[1]);
          });
        }
      } else {
        for (let i = 0; i < walk.path.length; i += skip) {
          const q = walk.path[i];
          if (q[3] > s) break;
          if (wide || q[3] > s - BEHIND) g.lineTo(q[0] - x, n - q[1]);
        }
        g.lineTo(0, 0);
      }
      g.stroke();
    },
  };
}

// image: baked/streets.png. at: baked/streets.json. Gives what draws it, in
// metres right and down from the trotter.
export function streetPicture(image, { west, north, cell }) {
  // Halves of it, and halves of those: shrunk all at once, streets shimmer.
  const sizes = [image];
  while (sizes.length < 6) {
    const last = sizes.at(-1);
    const half = document.createElement("canvas");
    [half.width, half.height] = [Math.ceil(last.width / 2), Math.ceil(last.height / 2)];
    const h = half.getContext("2d");
    h.fillStyle = MAP.water;
    h.fillRect(0, 0, half.width, half.height);
    h.drawImage(last, 0, 0, last.width / 2, last.height / 2);
    sizes.push(half);
  }
  return (g, { x, n }, near, scale) => {
    const dense = scale * Math.min(devicePixelRatio, 3) * cell; // pixels of the canvas to one of the picture
    const i = Math.max(0, Math.min(sizes.length - 1, Math.floor(Math.log2(1 / dense))));
    g.fillStyle = MAP.water;
    g.fillRect(-near, -near, 2 * near, 2 * near);
    const m = cell * 2 ** i;
    g.drawImage(sizes[i], west - x, n - north, sizes[i].width * m, sizes[i].height * m);
  };
}

export function createMinimap(map, canvas) {
  const g = canvas.getContext("2d");

  // walker: from the walk's at(). up: which way is up, and facing: which way the
  // arrow points, in radians clockwise from the grid's north. across: one of MAP.zooms.
  return (walker, up, across, facing = Math.atan2(...walker.dir)) => {
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    const density = Math.min(devicePixelRatio, 3);
    const px = [Math.round(width * density), Math.round(height * density)];
    if (canvas.width !== px[0] || canvas.height !== px[1]) [canvas.width, canvas.height] = px;
    const rim = [width / 2 - 9, height / 2 - 9]; // room for a marker to sit on the edge
    const frame = [-rim[0], -rim[1], 2 * rim[0], 2 * rim[1]];
    const scale = rim[0] / across;
    const place = (x, n) => turned((x - walker.x) * scale, (n - walker.n) * scale, up);

    g.setTransform(density, 0, 0, density, 0, 0);
    g.clearRect(0, 0, width, height);
    g.translate(width / 2, height / 2);

    g.save();
    g.beginPath();
    g.rect(...frame);
    g.fillStyle = MAP.block;
    g.fill();
    g.clip();
    g.rotate(-up);
    g.scale(scale, scale);
    map.paint(g, walker, across, scale);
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
    g.rotate(facing - up);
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

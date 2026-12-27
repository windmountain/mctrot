// What time the live walk is showing. It runs 20 minutes behind, so the GPS has
// usually arrived; when it hasn't, the trotter waits, then jogs to catch up.
export const DELAY = 20 * 60_000;
export const CATCH_UP = 1.75; // times real time

// deliveries: [{ at, until }] in order: at that moment, the track was known up
// to `until`. Returns the moment shown at each second from `start` to when the
// walk is over: { start, shown: Float64Array }.
export function playhead(deliveries, start, { delay = DELAY, catchUp = CATCH_UP } = {}) {
  const shown = [];
  const over = deliveries.at(-1).until;
  let at = start;
  let known = start;
  let next = 0;
  for (let now = start; at < over; now += 1000) {
    while (next < deliveries.length && deliveries[next].at <= now) known = Math.max(known, deliveries[next++].until);
    at = Math.max(at, Math.min(now - delay, known, at + 1000 * catchUp));
    shown.push(at);
  }
  return { start, shown: Float64Array.from(shown) };
}

// Where a line of [x, y, ts] is at a moment.
export function placeAt(line, ts) {
  let lo = 0;
  let hi = line.length - 1;
  if (ts <= line[0][2]) return line[0].slice(0, 2);
  if (ts >= line[hi][2]) return line[hi].slice(0, 2);
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (line[mid][2] <= ts) lo = mid;
    else hi = mid;
  }
  const [a, b] = [line[lo], line[hi]];
  const f = b[2] > a[2] ? (ts - a[2]) / (b[2] - a[2]) : 1;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

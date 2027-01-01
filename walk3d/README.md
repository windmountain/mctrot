# The 3D walk

A trotter walking through a gray Manhattan where only the McDonald's glow: the
planned route for January 2 (`recorder/route-plan.gpx`), a real walk from its
GPS, or any route the simulator finds.

    preview-walk3d            # in devenv shell: http://localhost:8010/

- http://localhost:8010/ is January 2 as planned, all 46 stops.
  http://localhost:8010/?walk=2026-11-21 is November 21 as it was.
- http://localhost:8010/?live is the walk that's on now, 20 minutes behind, or
  November 21 with `rehearse-walk 8:30` running: `live.js`, and
  recorder/README.md, "The live 3D walk".
- On the site it's at `/walk/`, opened by the simulator's WALK button (hidden
  for now: `hamish()` in the console there shows it). The link
  has the stops and times in it; `route.js` says how, and joins up the walk.
  `site.mjs` puts the page in `website/build/walk/` (about 100 MB, nearly all
  of it the island's tiles) when the website is built. Only walks from links
  and the live one (`/walk/?live`) are there, not the baked January 2 and
  November 21.
- `legs.mjs` bakes the walk between every two McDonald's, on the sidewalks:
  `baked/legs/`, about two minutes, after `island.mjs`. Also the ways up to
  each one from either side: a walk begins on the side it won't leave by.
- `bake-walk3d` makes the island and the legs again, for when the stores
  change. `run-all` does it.
- `planned-walk.mjs` joins the planned route's legs, with its planned
  times: `baked/walks/2027-01-02.json`. Rerun it when the route changes
  (`preview-walk3d` does).
- `scene.js` is the city, the sky and the camera; the numbers worth tuning are
  `LOOK` and `CAMERA` at the top. `walk.js` is where the trotter is and when.
- `minimap.js` is the tall map in the corner, with uptown always up, and zoom buttons.
  Every McDonald's is on it: red, or gray under the route once it's done (live: eaten).
  The arrow is the way the trotter's going: looking around doesn't turn it.
  Zoomed far out it uses a picture of all the streets, from `streets.mjs`,
  which also says what's water.
- `snap.js` snaps a track to where a person can walk. `node walkable.mjs` makes the grid it needs, all of Manhattan at 1 m.
  `node --experimental-strip-types snap-nov21.mjs` tries it on the Nov 21 walk
  and draws the result for `snap.html`; then `node snap-base.mjs` adds the
  city's shapes under it. Its scrubber replays the day as the live page would
  have had it; `delay.js` says what moment is on show.
- `island.mjs` bakes all of Manhattan (about a minute, after `walkable.mjs`):
  one `baked/island/city.json` and a 240 m tile for each bit of ground, on a grid
  turned 29° to the streets. `island.js` loads and draws them around the
  trotter. `walk-track.mjs` makes the Nov 21 GPS into a walk through it.
- `stops.js` works out when the trotter really went into each McDonald's and
  came out, from GPS 40 m either side of the door. An order from there (a
  receipt; on Nov 21, a check-in) lets it tell a 20-second pickup from
  walking past. `track.js` joins the stops up along the sidewalks. The recorder
  runs both, and `snap.js`, for the live walk; `recorder-map.mjs` gives it the
  map it needs, in `recorder/walk-map/`.
- `queensboro.js` is the Queensboro Bridge's roadways. `queensboro.mjs` bakes their
  outlines.
- `pavement.js` makes the ground wet or white: damp, then shiny, then puddles, or
  snow in patches and then all over. A weather button wets it over a few seconds. Live,
  it's as wet as the recorder works out (`recorder/api/src/pavement.ts`).
  `GLSLANG=$(nix build nixpkgs#glslang^bin --no-link --print-out-paths)/bin/glslang node --test pavement.test.mjs`
  also compiles its shader.
- `trotter.mjs` turns a rigged FBX into `trotter.glb`, the model that walks.
- The sky is `recorder/api/src/sky.ts`, copied in by `sky.mjs`.
- `hamish()` in the browser's console shows the secret controls, or hides
  them, and stays that way after a refresh: building color, first person, the time of day, rain and snow, and a jump to
  just before the next McDonald's.
- While the trotter is in a McDonald's, the camera walks backward across the
  street and comes back to meet them: `CROSSING` in `scene.js`. "Park at
  a McD's", one of the secret controls, stops outside one, to look at the storefront: drag to go round it.
- `main.js` lists the keys and the URL options.
- The rivers are cut out along the borough outlines, by `streets.mjs`.
- `node --test` walks both without drawing them.

## Credits

- Trotter: `Animated Human.fbx`, from the [Animated Man
  Pack](https://quaternius.com/packs/animatedman.html) by Quaternius, public
  domain ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)).

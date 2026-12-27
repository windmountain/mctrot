# The 3D walk (a test)

A trotter walking the planned route (`recorder/route-plan.gpx`) through a gray
Manhattan where only the McDonald's glow. One stretch for now: SHORTY to
PIANO FACTORY, 6:08 to 6:34 AM. Separate from the website and the recorder.

    preview-walk3d            # in devenv shell: http://localhost:8010/

- `bake.mjs` turns `data/` (see `datapackage.json`) into `baked/slice.json`:
  terrain, sidewalks, storefronts, a walkable path from door to door, and only
  the buildings that can be seen from it. Rerun it when the route or the data
  changes: `node bake.mjs [first stop] [last stop]`, by nickname.
- `scene.js` is the city, the sky and the camera; the numbers worth tuning are
  `LOOK` and `CAMERA` at the top. `walk.js` is where the trotter is and when.
- `minimap.js` is the tall map in the corner, turned with the camera, with zoom buttons.
- `snap.js` snaps a real GPS track to where a person can walk; not in the scene
  yet. `node walkable.mjs` makes the grid it needs, all of Manhattan at 1 m.
  `node --experimental-strip-types snap-nov21.mjs` tries it on the Nov 21 walk
  and draws the result for `snap.html`; then `node snap-base.mjs` adds the
  city's shapes under it. Its scrubber replays the day as the live page would
  have had it; `delay.js` says what moment is on show.
- `island.mjs` bakes all of Manhattan (about a minute, after `walkable.mjs`):
  one `baked/island/city.json` and a 240 m tile for each bit of ground, on a grid
  turned 29° to the streets. `island.js` loads and draws them around the
  trotter. `walk-track.mjs` makes the Nov 21 GPS into a walk through it:
  http://localhost:8010/?walk=2026-11-21
- `trotter.mjs` turns a rigged FBX into `trotter.glb`, the model that walks.
- The sky is `recorder/api/src/sky.ts`, copied in by the bake.
- `main.js` lists the keys and the URL options.
- `node --test` walks the whole stretch without drawing it.

## Credits

- Trotter: `Animated Human.fbx`, from the [Animated Man
  Pack](https://quaternius.com/packs/animatedman.html) by Quaternius, public
  domain ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)).

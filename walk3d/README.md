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
- `trotter.mjs` turns a rigged FBX into `trotter.glb`, the model that walks.
- The sky is `recorder/api/src/sky.ts`, copied in by the bake.
- `main.js` lists the keys and the URL options.
- `node --test` walks the whole stretch without drawing it.

## Credits

- Trotter: `Animated Human.fbx`, source and licence still to be filled in.

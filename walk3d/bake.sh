#!/usr/bin/env bash
# Makes what the 3D walk needs in baked/ (see README.md): whatever's missing,
# or with "stores", also the island and the legs between its McDonald's again,
# as run-all may have changed them. Run inside `devenv shell`.
set -euo pipefail
cd "$(dirname "$0")"

again() { [ "$stores" = stores ]; }
stores="${1:-}"

[ -d node_modules/three ] || npm ci
[ -f baked/sky.js ] || node --disable-warning=ExperimentalWarning sky.mjs
[ -f baked/walkable.bin ] || node walkable.mjs
[ -f baked/shore.json ] || node streets.mjs
if again || [ ! -f baked/island/city.json ]; then node island.mjs; fi
[ -f baked/queensboro.json ] || node queensboro.mjs
if again || [ ! -d baked/legs ]; then node legs.mjs; fi
[ -f baked/legs/starts.json ] || node legs.mjs starts
if again || [ ! -f ../recorder/walk-map/ground.gz ]; then node recorder-map.mjs; fi

set -euo pipefail

# Fetch Manhattan's McDonald's: a dated snapshot in mcdonalds-locations/ if
# anything changed, and the latest in data/manhattan-mcdonalds-locations.geojson
# (see fetch_mcds.mjs). Run by fetch.py (see the "script" on that resource in
# datapackage.json) and run-all, or directly.

node "$(dirname "$0")/fetch_mcds.mjs"

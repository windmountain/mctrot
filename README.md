# McTrot Tools

McTrot is an annual personal challenge to eat at every McDonald's in Manhattan, on foot, in one go. I've been doing this annually since 2022. Making a map has always been [part of the tradition](/about/previous-mctrot-maps/) and this repo is about making a souped-up GIS one for 2026.

(I am more a student of McDonald's than a straight-ahead fan, and also use the company as a springboard to learn about finance, management, and supply chains at [Hamburger Business Review](https://www.hamburgerbusinessreview.com/).)

This repo contains tools for:
- downloading current McDonald's locations from their API
- researching and cataloging historical McDonald's locations from microfiche at NYPL
- making a map
  - downloading geospatial layers from NYC Open Data
  - massaging layers into Postgres views
  - designing the map in QGIS
- computing a walking-distance cost matrix between every pair of locations by routing along sidewalk centerlines with pgRouting
- solving the TSP (traveling salesman problem) to find the shortest walking route that visits every location, using simulated annealing (`tsp.ipynb`)
- solving TSPTW (TSP with time windows) to find the shortest route at a given pace while making sure that they're all open when I get to them
- doing analysis on the TSPTW solutions per pace

This repository manages its external dependencies (gdal, postgres, jq, etc.) with [devenv.sh](https://devenv.sh).

# Running everything

`devenv shell -- run-all` (or just `run-all` inside `devenv shell`) does every step below in order: re-scrape McDonald's, fetch any missing data, load the database from scratch, solve, analyze, export the map and the simulator's data, and build the website. It takes a while. The sections below explain each step and how to run them one at a time.

## Nicknames

Every location gets a nickname (e.g. MACYS, OCCUPY). They live in `data/nicknames.json`, which, unlike the rest of `data/`, is committed and isn't fetched or listed in datapackage.json. A location without a nickname (say, a new McDonald's) shows up by its street address. To name it, after `run-all` has loaded the database:

```
devenv shell -- nickname-interview   # asks for each location's nickname, then saves data/nicknames.json
```

Then re-run `run-all` (or just the simulator export and website build) to use the new names.

## Nutrition

Nutrition facts for McDonald's menu items are collected by hand from McDonald's website, because its terms don't allow scraping. The interview opens each item's page in your browser; copy the whole page and paste it back. It saves the text as is to `data/mcd-nutrition-pasted.json` (not committed), and when you finish or quit, reads the numbers out of it into `data/mcd-nutrition.json` (committed). Parsing replaces the numbers of every pasted item, typed corrections included. For an item that's just some number of another one, press `=` instead of pasting and type, say, `3 x Chocolate Chip Cookie`. This doesn't need the database:

```
devenv shell -- nutrition-interview              # asks about every item that isn't done yet
devenv shell -- nutrition-interview "Big Mac"    # asks about one item, new or not
devenv shell -- nutrition-interview --type       # type in each number instead, straight into data/mcd-nutrition.json
devenv shell -- nutrition-parse                  # just read the pasted text again
```

The recorder matches receipts to these by name, for the calories on /live, ignoring ®, ™ and capitals. If a receipt calls an item something else, run `nutrition-interview "<name on the receipt>"` and press `=`. Only the name is matched, not the flavors listed under it: "1 Cookie" gets the same numbers whichever cookie it was.

# Fetching data

The data dependencies of this map are listed in datapackage.json. Datapackage is a [specification](https://datapackage.org/standard/data-package/) for documenting where data came from, how it's licensed, etc.

For some of these dependencies, you will need an account with NYC Open Data. Follow these steps:
- Copy the .env.example file to a new file named .env.
- Visit [their sign up page](https://data.cityofnewyork.us/signup) and sign up.
- Verify your email address.
- Go to [Developer Settings](https://data.cityofnewyork.us/profile/edit/developer_settings).
- Click the "Create new API Key" button. Give it a name.
- Fill in your .env file with your new API Key ID and Api Key Secret.

Once set up, fetch the data by running the fetch.py Python script.

Current McDonald's locations aren't open data: `scripts/fetch_mcds.sh` gets them from the McDonald's restaurant locator API. `run-all` always runs it; fetch.py runs it if the file is missing, or with `--force`. It keeps only the stores inside Manhattan's outline (`data/borough-boundaries.geojson`) and writes:

- `mcdonalds-locations/manhattan/<date>.geojson`, a dated snapshot, but only if anything in it changed since the last one. These are committed: they're the history. The script prints what changed.
- `data/manhattan-mcdonalds-locations.geojson`, a copy of the latest snapshot, which is what everything else here reads. Its hash and `accessed` date in datapackage.json are updated too.

An archived attempt keeps its own copy, from the newest snapshot up to its day (`recorder/export/<mctrotter>/<date>/mcdonalds-locations.geojson`), so its replay shows that day's hours.

Stores are identified everywhere by McDonald's national store number (`nationalStoreNumber`; `mcd_id` in the database and the website's data). App receipts have it as "MCD-US-<number>". `NED` and `ROA` are McDonald's own tags; we don't know what they mean.

# Postgres and QGIS

Much of this project is concerned with loading data into Postgres, using views to filter what's relevant for McTrot, and bringing those views into QGIS for designing an actual map. Loading data directly into QGIS makes things too sluggish.

~~Start Postgres with `devenv up`~~ Running Postgres from devenv is disabled because the pgrouting extension there is busted. Try [Postgres.app](https://postgresapp.com) if you're on a Mac. If you're not on a Mac, there are [many other options](https://www.postgresql.org/download/). The main thing is you want a local server running on the default port.

Run `devenv shell` and then `./scripts/load.sh` to set up the mctrot database, import data from data/, and make map-specific views.

Download and open [QGIS](https://qgis.org), create a new project, open the Data Source Manager window and a new Postgres connection with these details:

- name: mctrot
- host: 127.0.0.1
- port: 5432
- database: mctrot

Choose tables to add into the project. Each table makes a layer on the map, with settings for how it's drawn and labeled.

# Route optimization

Route optimization happens in two phases: loading (above), then solving. The solve step reads from the database and writes results back to it.

Python dependencies are declared in `pyproject.toml`. To install them:

```
uv sync
```

## Solving

Run one of the solve scripts to execute a notebook and write results to Postgres:

```
./scripts/solve_tsptw_single.sh
./scripts/solve_tsptw_multi.sh
```

Or open and run notebooks interactively with `uv run jupyter lab`.

## Post-solve analysis

After solving, run analysis scripts to derive summary tables from the results:

```
./scripts/create_tsptw_multi_route_segments.sh   # sidewalk segments for each pace's route
./scripts/create_tsptw_multi_analytics.sh        # per-pace analytics (length, total time, hours to close)
```

These depend on the solve having run first. The analytics script also prints a summary table to stdout.

To generate a PDF chart of the analytics:

```
uv run scripts/chart_tsptw_multi_analytics.py
```

This writes `output/tsptw_multi_analytics.pdf` with two line charts: route length and minimum hours to close, both by pace.

# Map export

This only depends on `scripts/create_routes.sh` having been run — no TSP solve step required.

```
./scripts/create_route_pair_segments.sh   # per-pair-tagged, deduplicated sidewalk edges
uv run scripts/export_map_svg.py          # writes output/mctrot_map.svg
```

The export reprojects everything to EPSG:2263 (NAD83 / New York Long Island State Plane, US feet) and rotates it 29.0° so Manhattan's street grid runs perfectly vertical. Each sidewalk edge in the output is tagged with a CSS class per location-pair whose route uses it (e.g. `l23-l47`), so a future frontend can toggle one pair's route on and off without duplicating geometry.

## Cue sheet

Turn-by-turn directions for the route plan (`recorder/route-plan.gpx`), with street names from `data/`:

```
cue-sheet               # writes output/cue-sheet.html
cue-sheet route.gpx     # for another of the simulator's GPX downloads
```

It's one file, to print or to keep on a phone without signal. Make it again when the route plan changes.

# Website

`website/` holds the hand-written pages of mctrot.nyc plus the Elm source (`website/src/`) for `simulator.html` and `mega-search.html` (the simulator's search run across every start location and many start times; the search itself is `Search.elm`, shared by both). The deployable site is `website/build/`, which is committed. Rebuild it after changing any page, CSS, or Elm:

```
devenv shell -- website/build.sh   # copies public pages/assets, compiles the Elm programs into build/js/
```

Elm tests: `cd website && elm-test`.

The build includes the 3D walk (`walk3d/README.md`) at `/walk/`, from files baked on this machine; if they're missing it stops, before touching `website/build/`, and says to run `bake-walk3d`.

Preview the site the way Netlify serves it (pretty URLs, and `website/_redirects`, so `/live/map` and the other `/live` views work):

```
preview-website   # build, serve at http://localhost:8000/live, rebuild on every save in website/
serve-website     # just serve website/build/ as it is
```

Both take an optional port (`preview-website 9000`). They're devenv scripts, so run them in the devenv shell (or with `devenv shell -- preview-website`); the server itself is `scripts/serve_site.mjs`.

`/live` reads the real recorder; add `?api=http://localhost:3000` to use a local one.

The simulator uses the site's icons but has its own share image and web app manifest in `website/sim/`. The share image's source is a hand-editable SVG (`og.svg`, with each element grouped by name); render the PNG from it with headless Chrome:

```
node scripts/render_simulator_previews.mjs   # then website/build.sh to copy them into build/
```

# A note on AI

This GIS endeavor began in 2024 with the usual kind of Googling around for stuff. In 2026 I started using Claude pretty heavily to build on what's here and go on side quests like the route optimization.

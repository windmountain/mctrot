{ pkgs, lib, config, inputs, ... }:

{
  packages = [
    pkgs.unixtools.script
    pkgs.pv
    pkgs.entr
    pkgs.gdal
    pkgs.git
    pkgs.jq
    pkgs.postgresql_18 # for psql, see below note on services.postgres
    pkgs.elmPackages.elm # website/build.sh
    pkgs.elmPackages.elm-test
    pkgs.terser
  ];

  dotenv.enable = true;

  scripts.hello.exec = ''
    echo "welcome to mctrot tools"
  '';

  scripts.ss.exec = ''
    git status
  '';

  # Rebuild everything, in order: fetch data (always re-scraping McDonald's),
  # load the database from scratch, solve, analyze, export the map and the
  # website simulator's data, and build the website.
  #
  # Needs a local Postgres with PostGIS and pgRouting on 127.0.0.1:5432 (see
  # README), and .env credentials for NYC Open Data if any data is missing.
  #
  # Not included: naming new locations (interactive; see nickname-interview
  # below -- until then the simulator export uses their addresses).
  scripts.run-all.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT"

    step() { printf '\n==> %s\n' "$*"; }

    step "Fetch any missing data"
    uv run fetch.py

    step "Fetch Manhattan's current McDonald's"
    bash scripts/fetch_mcds.sh

    step "Scrape Macy's Herald Square hours (for the McDonald's inside it)"
    bash scripts/fetch_macys_hours.sh

    step "Load the database"
    bash scripts/load.sh

    step "Solve TSP and TSPTW"
    bash scripts/solve_tsp.sh
    bash scripts/solve_tsptw_single.sh
    bash scripts/solve_tsptw_multi.sh

    step "Post-solve route segments and analytics"
    bash scripts/create_tsp_route_segments.sh
    bash scripts/create_tsptw_single_route_segments.sh
    bash scripts/create_tsptw_multi_route_segments.sh
    bash scripts/create_tsptw_multi_analytics.sh
    uv run scripts/chart_tsptw_multi_analytics.py

    step "Export the map"
    bash scripts/create_route_pair_segments.sh
    uv run scripts/export_map_svg.py

    step "Export the simulator's data"
    uv run scripts/export_simulator_data.py

    step "Bake the 3D walk"
    bash walk3d/bake.sh stores

    step "Build the website"
    bash website/build.sh

    step "Done"
  '';

  # Just the last step of run-all: assemble the deployable site in
  # website/build/ from what's already exported (see website/build.sh).
  scripts.build-website.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT"

    bash website/build.sh
  '';

  # Make the 3D walk's files (walk3d/README.md) again, for the stores and the
  # legs between them as they are now (a few minutes). Part of run-all.
  scripts.bake-walk3d.exec = ''
    set -euo pipefail
    bash "$DEVENV_ROOT/walk3d/bake.sh" stores
  '';

  # The 3D walk (walk3d/README.md), served on its own. The site has it too, at
  # /walk/, but only for links from the simulator. Bakes what's missing, and the
  # Jan 2 walk every time, as the route may have changed (seconds).
  # Usage: preview-walk3d [port]
  scripts.preview-walk3d.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT/walk3d"

    bash bake.sh
    [ -f baked/walks/2026-11-21.json ] ||
      node --disable-warning=ExperimentalWarning --experimental-strip-types walk-track.mjs
    node planned-walk.mjs
    echo "http://localhost:''${1:-8010}/"
    exec python3 serve.py "''${1:-8010}"
  '';

  # Try the live 3D walk: plays November 21 back through the recorder's own
  # code, as if it were that day at some time. Watch it with preview-walk3d
  # running, at the address it prints. Usage: rehearse-walk [8:30]
  scripts.rehearse-walk.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT/recorder"
    exec nix develop . -c node tools/rehearse-walk.ts "$@"
  '';

  # Turn-by-turn directions for the route plan (or another of the simulator's
  # GPX downloads): output/cue-sheet.html, to print or to keep on a phone.
  # Usage: cue-sheet [route.gpx]
  scripts.cue-sheet.exec = ''
    set -euo pipefail
    node "$DEVENV_ROOT/scripts/cue_sheet.mjs" "$@"
  '';

  # Serve website/build/ as Netlify does (pretty URLs and website/_redirects,
  # so /live/map and the other /live views work), as it is now: no build.
  # Usage: serve-website [port]   (default 8000)
  scripts.serve-website.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT"

    node scripts/serve_site.mjs "''${1:-8000}"
  '';

  # Build the site, serve it (as serve-website), and rebuild whenever a
  # file in website/ is saved; reload the browser to see the change.
  # Ctrl-C stops both. Usage: preview-website [port]   (default 8000)
  scripts.preview-website.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT"

    bash website/build.sh
    node scripts/serve_site.mjs "''${1:-8000}" &
    server=$!
    trap 'kill "$server" 2>/dev/null' EXIT
    trap 'exit 0' INT TERM

    echo "Watching website/ and rebuilding on save. Ctrl-C to stop."
    # entr -d also stops when a file is added, so the list is found again.
    while true; do
      find website/src website/css website/js website/*.html website/*/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]/index.html website/_redirects -type f \
        | entr -dnp bash website/build.sh || true
    done
  '';

  # Walk through an attempt's event lifecycle (recorder/lifecycle.sh):
  # bring the recorder up, or archive the attempt and retire it. Resumable.
  # Usage: recorder up|down <mctrotter>/<date>, recorder status|abort
  scripts.recorder.exec = ''
    exec "$DEVENV_ROOT/recorder/lifecycle.sh" "$@"
  '';

  # Start a McTrot attempt's page at mctrot.nyc/<mctrotter>/<date>: live
  # on the day, its replay afterwards (scripts/new_attempt.mjs; see
  # recorder/README.md, "Event lifecycle").
  # Usage: new-attempt "<McTrotter>" <YYYY-MM-DD> "<attempt name>"
  scripts.new-attempt.exec = ''
    exec node "$DEVENV_ROOT/scripts/new_attempt.mjs" "$@"
  '';

  # Export an attempt's recording as one JSON file for its replay page
  # (recorder/export/export-archive.ts), with sizes by section and the
  # media files it references. Its ingredients are in
  # recorder/export/<mctrotter>/<date>/: recorded.json (GPS, posts, weather
  # and the rest, dumped from the event's database), the route plan, the
  # radio program and the skips. Plain Node: no packages, no database, no
  # recorder (see recorder/README.md).
  # Usage: export-archive <mctrotter>/<date> [out.json]
  #   e.g. export-archive zach-rose/2026-11-21 (default out.json:
  #   website/<mctrotter>/<date>/archive.json, the attempt page's data,
  #   beside its photos in media/)
  scripts.export-archive.exec = ''
    set -euo pipefail
    attempt="''${1:?usage: export-archive <mctrotter>/<date> [out.json]}"
    # A relative out.json is from where the script was run.
    out="''${2:-$DEVENV_ROOT/website/$attempt/archive.json}"
    case "$out" in /*) ;; *) out="$PWD/$out" ;; esac
    exec node --experimental-strip-types --disable-warning=ExperimentalWarning \
      "$DEVENV_ROOT/recorder/export/export-archive.ts" "$attempt" "$out"
  '';

  # Interactively name (or rename) locations, then save every nickname to
  # data/nicknames.json -- committed, unlike the rest of data/, and not
  # managed by datapackage.json/fetch.py. Needs a loaded database (run-all).
  # Re-run run-all (or just the simulator export and website build) after.
  scripts.nickname-interview.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT"

    uv run scripts/nickname_interview.py "$@"
    uv run scripts/dump_nicknames.py > data/nicknames.json.tmp
    mv data/nicknames.json.tmp data/nicknames.json
    echo "Saved data/nicknames.json"
  '';

  # Interactively collect menu items' nutrition facts, pasted from
  # McDonald's site into data/mcd-nutrition-pasted.json (or, with --type,
  # typed into data/mcd-nutrition.json, which is committed). No database.
  scripts.nutrition-interview.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT"

    uv run scripts/nutrition_interview.py "$@"
  '';

  # Read the pasted text into data/mcd-nutrition.json.
  scripts.nutrition-parse.exec = ''
    set -euo pipefail
    cd "$DEVENV_ROOT"

    uv run scripts/parse_nutrition.py "$@"
  '';

  languages.javascript = {
    enable = true;
    npm = {
      enable = true;
      install.enable = true;
    };
  };

  # The venv (.devenv/state/venv) is activated in the shell, so plain
  # `python3 scripts/...` gets pyproject.toml's dependencies (psycopg etc.)
  # just like `uv run` does.
  languages.python = {
    enable = true;
    venv.enable = true;
    uv = {
      enable = true;
      sync.enable = true;
    };
  };

  enterShell = ''
    hello
    git --version
  '';

  # https://devenv.sh/tests/
  enterTest = ''
    echo "Running tests"
    git --version | grep "2.42.0"
  '';


  # The pgrouting extension isn't working under nix/devenv.
  # Until it is, I'm disabling services.postgres and using Postgres.app, which
  # runs a server on 127.0.0.1:5432 just like would be done here.
  # (Postgres.app comes with pgrouting.)
  services.postgres = {
    enable = false; # the part that disables this service
    package = pkgs.postgresql_18;
    initialDatabases = [{ name = "mctrot"; }];
    extensions = extensions: [
      extensions.postgis
      # extensions.pgrouting # not working, see above
    ];
    listen_addresses = "127.0.0.1";
  };

  # https://devenv.sh/languages/
  # languages.nix.enable = true;

  # https://devenv.sh/pre-commit-hooks/
  # pre-commit.hooks.shellcheck.enable = true;

  # https://devenv.sh/processes/
  # processes.ping.exec = "ping example.com";

  # See full reference at https://devenv.sh/reference/options/
}

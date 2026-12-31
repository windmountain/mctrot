#!/usr/bin/env bash
# Assembles the deployable site in build/: copies the public pages and
# assets (including geo/route-legs.json, which the simulator fetches for its
# GPX export, sim/, the simulator's own share image and manifest, and
# live-share/og.png, /live's share image), and
# puts the 3D walk at /walk/ (walk3d/site.mjs), and compiles the Elm programs into build/js/: the simulator, the mega search
# page, the mega search's worker, and /live (alongside js/'s hand-written
# scripts).
# Run inside `devenv shell` (for elm and terser). Does not regenerate map
# data; run scripts/export_simulator_data.py for that (see README).
set -euo pipefail
cd "$(dirname "$0")"

node ../walk3d/site.mjs check

rm -rf build
mkdir -p build/js

for page in *.html; do
  [ "$page" = "preview-studio.html" ] && continue
  cp "$page" build/
done

# The Results page's RSS feed, made from its table (see the script).
node ../scripts/results_feed.mjs results.html build/results.xml

cp -R css geo sim build/
# Loose files to download by address (/files/BII.svg); no page links to them.
cp -R files build/
# Attempts, at /<mctrotter>/<date> (e.g. zach-rose/2026-11-21; made by
# new-attempt): each one's page, and once it's over, the replay's
# archive.json, og.png and media/ (made by export-archive; see
# src/Live.elm). Only these, by name: nothing else in the folder (og.svg)
# is meant for the site.
attempts=(*/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9])
for attempt in "${attempts[@]}"; do
  mkdir -p "build/$attempt"
  cp "$attempt/index.html" "build/$attempt/"
  for file in archive.json og.png; do
    if [ -f "$attempt/$file" ]; then cp "$attempt/$file" "build/$attempt/"; fi
  done
  if [ -d "$attempt/media" ]; then cp -R "$attempt/media" "build/$attempt/"; fi
done
mkdir -p build/live-share
cp live-share/og.png build/live-share/
cp favicon.svg favicon.ico favicon-16.png favicon-32.png favicon-48.png \
  apple-touch-icon.png icon-192.png icon-512.png \
  site.webmanifest og-image.png robots.txt sitemap.xml _redirects build/

cp js/*.js build/js/

# The 3D walk, which the simulator's WALK button opens.
node ../walk3d/site.mjs build/walk

# Each Elm program, optimized and minified.
compile() {
  elm make "src/$1.elm" --optimize --output="build/js/$2.unmin.js"
  terser "build/js/$2.unmin.js" --compress 'pure_funcs=[F2,F3,F4,F5,F6,F7,F8,F9,A2,A3,A4,A5,A6,A7,A8,A9],pure_getters,keep_fargs=false,unsafe_comps,unsafe' --mangle \
    --output "build/js/$2.js"
  rm "build/js/$2.unmin.js"
}

compile Simulator simulator
compile MegaSearch mega-search
compile MegaSearchWorker mega-search-worker-elm
compile Live live

# The attempts' (and /live's) scripts and stylesheets get their contents'
# fingerprint in the address (/js/live.js?v=3f9a…), so a browser never
# runs a stale copy it kept from before a change: a changed file has a new
# address.
for page in "${attempts[@]/#/build/}" build/live.html; do
  [ "$page" = build/live.html ] || page="$page/index.html"
  for asset in js/live.js js/pair-player.js css/style.css; do
    hash=$(shasum -a 256 "build/$asset" | cut -c1-10)
    sed -i.bak "s|\"/$asset\"|\"/$asset?v=$hash\"|" "$page"
  done
  rm "$page.bak"
done

# McTrot in big letters, as a comment in every page. After the charset, which
# browsers look for only in a page's first 1024 bytes.
find build -name '*.html' | while read -r page; do
  awk -v art=templates/wordmark.html '
    { print }
    !done && tolower($0) ~ /<meta charset=/ { while ((getline line < art) > 0) print line; done = 1 }
    END { exit !done }
  ' "$page" > "$page.new" || { echo "$page has no charset line to put the wordmark after" >&2; exit 1; }
  mv "$page.new" "$page"
done

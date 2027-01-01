#!/usr/bin/env bash
# A McTrot attempt's event lifecycle, as a do-nothing script: it walks
# through bringing the recorder up for an attempt and archiving and
# retiring it afterwards, one step at a time. Steps that are commands it
# runs; steps that need a person (consoles, a phone, a walk) it prints and
# waits on. Over time, more steps can become commands.
#
#   recorder up <mctrotter>/<date>     e.g. zach-rose/2027-01-02 (devenv;
#                                  or recorder/lifecycle.sh, the same)
#   recorder down <mctrotter>/<date>
#   recorder status
#   recorder abort
#
# Progress is kept in one file, recorder/.lifecycle (gitignored): which
# run, which attempt, the answers given (the Droplet's IP), and the steps
# done. Stopping (Ctrl-C, a failed command) keeps it; running the same
# command again resumes at the first step not done. Finishing deletes it,
# and so does `abort`, which undoes nothing.
#
# See README.md, "Event lifecycle", for what each step is for.
set -euo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
REC="$ROOT/recorder"
STATE="$REC/.lifecycle"
HOST="recorder.mctrot.nyc"

bold=$'\e[1m' dim=$'\e[2m' red=$'\e[31m' green=$'\e[32m' off=$'\e[0m'

direction="" attempt="" ip="" show_dir="" done=""

# --- State --------------------------------------------------------------

load() {
  if [ -f "$STATE" ]; then
    # shellcheck disable=SC1090
    source "$STATE"
  fi
}

save() {
  {
    echo "# recorder/lifecycle.sh's progress. Delete with: recorder/lifecycle.sh abort"
    printf 'direction=%q\n' "$direction"
    printf 'attempt=%q\n' "$attempt"
    printf 'ip=%q\n' "$ip"
    printf 'show_dir=%q\n' "$show_dir"
    printf 'done=%q\n' "$done"
  } >"$STATE"
}

is_done() { [[ " $done " == *" $1 "* ]]; }

# --- Talking to the person ------------------------------------------------

say() { printf '%s\n' "$@"; }
cmd() { printf '  %s$ %s%s\n' "$dim" "$*" "$off"; }

# Wait until the person says the manual part is done.
pause() {
  read -r -p "${bold}Press Enter when that's done${off} (Ctrl-C stops; progress is kept) " _
}

# Ask for a value once; it's kept in the state file.
ask() {
  local var=$1 prompt=$2 value
  if [ -n "${!var}" ]; then
    say "$prompt: ${!var} (from $STATE)"
    return
  fi
  read -r -p "$prompt: " value
  [ -n "$value" ] || { say "${red}Nothing given.${off}"; exit 1; }
  printf -v "$var" '%s' "$value"
  save
}

# Something that can't be taken back: type the word to go ahead.
confirm() {
  local word=$1 typed
  read -r -p "Type ${bold}$word${off} to go ahead: " typed
  [ "$typed" = "$word" ] || { say "${red}Not confirmed: stopping. Progress is kept.${off}"; exit 1; }
}

# Run a command, showing it first.
run() {
  cmd "$*"
  "$@"
}

# --- Running the steps ----------------------------------------------------

# steps: "name|what it is" pairs, run in order by step_<name>.
run_steps() {
  local total=${#steps[@]} i=0 entry name what
  for entry in "${steps[@]}"; do
    i=$((i + 1))
    name=${entry%%|*}
    what=${entry#*|}
    if is_done "$name"; then
      say "${dim}[$i/$total] $name: done${off}"
      continue
    fi
    say "" "${bold}[$i/$total] $name${off}: $what"
    "step_${direction}_${name//-/_}"
    done="${done:+$done }$name"
    save
    say "${green}✓ $name${off}"
  done
}

slug() { echo "${attempt%/*}"; }
date_of() { echo "${attempt#*/}"; }

# --- Up: bring the recorder up for an attempt ---------------------------------

up_steps=(
  "code|the recorder's code is in the repo, with recorder.live off"
  "page|the attempt's page"
  "route-plan|the day's route plan"
  "droplet|a Droplet, a Volume and a firewall"
  "dns|recorder.mctrot.nyc points at the Droplet"
  "install|NixOS on the Droplet"
  "rekey|the secrets, readable by the new machine"
  "deploy|the recorder running"
  "accounts|Face ID, Overland and guest email"
  "radio|the show uploaded and playing"
  "rehearse|a test walk, then wiped"
  "lock|recorder.live on, and a snapshot"
  "live|/live points at the attempt"
)

step_up_code() {
  if [ ! -f "$REC/flake.nix" ]; then
    say "recorder/ has only export/ and the README. Restore the server from the commit README.md names under \"Full recorder at\":"
    cmd "git checkout <sha> -- recorder"
    pause
    [ -f "$REC/flake.nix" ] || { say "${red}Still no recorder/flake.nix.${off}"; exit 1; }
  fi
  if grep -q '^  recorder.live = true;' "$REC/host/configuration.nix"; then
    say "recorder.live is on; turning it off for setup (wipe and dislocate need it off)."
    /usr/bin/sed -i '' 's/^  recorder.live = true;/  recorder.live = false;/' "$REC/host/configuration.nix"
  fi
  local version
  version=$(sed -n 's/^export const SCHEMA_VERSION = \([0-9]*\);/\1/p' "$REC/api/src/schema.ts")
  say "SCHEMA_VERSION is $version (api/src/schema.ts). A new Volume starts with an empty database, so nothing to do."
}

step_up_page() {
  local page="$ROOT/website/$attempt/index.html"
  if [ ! -f "$page" ]; then
    say "No page at website/$attempt/. Make it (in devenv shell), then build, look at it and commit:"
    cmd "new-attempt \"<McTrotter>\" $(date_of) \"<attempt name>\""
    pause
    [ -f "$page" ] || { say "${red}Still no website/$attempt/index.html.${off}"; exit 1; }
  fi
  say "website/$attempt/index.html is there."
}

step_up_route_plan() {
  say "In the simulator, set the day to $(date_of) and the start time, download the GPX, and save it as recorder/route-plan.gpx, then commit it in git (the deploy builds from git). First run-all, so it has the latest McDonald's."
  pause
  if ! grep -q "<time>$(date_of)T" "$REC/route-plan.gpx"; then
    say "${red}recorder/route-plan.gpx has no times on $(date_of): is it still an old plan?${off}"
    exit 1
  fi
  say "recorder/route-plan.gpx is for $(date_of)."
}

step_up_droplet() {
  say "In the DigitalOcean console (README.md, \"The real server\"):" \
    "  - Droplet: name recorder, NYC, Ubuntu or Debian, 2–4 GB, IPv6 on, your SSH key" \
    "  - Volume: named exactly recorder-data, 30 GB, same datacenter, attached, auto-format ext4" \
    "  - Cloud Firewall: TCP 80 and 443 from anywhere, 22 from your IP only"
  pause
  ask ip "The Droplet's IPv4 address"
}

step_up_dns() {
  say "In Namecheap, Advanced DNS: set the A record 'recorder' to $ip (and AAAA to its IPv6), TTL 5 min." \
    "The CNAMEs api, radio and media stay pointed at recorder.mctrot.nyc."
  pause
  local seen
  while :; do
    seen=$(dig +short "$HOST" A | tail -1)
    [ "$seen" = "$ip" ] && break
    say "$HOST is '${seen:-nothing}', not $ip yet."
    read -r -p "Enter to check again (Ctrl-C stops) " _
  done
  say "$HOST is $ip."
}

step_up_install() {
  say "nixos-anywhere will wipe the Droplet's own disk (not the Volume) and install NixOS."
  confirm install
  (cd "$REC" && run nix run .#install -- "$ip")
  ssh-keygen -R "$ip" >/dev/null 2>&1 || true
  ssh-keygen -R "$HOST" >/dev/null 2>&1 || true
}

step_up_rekey() {
  local key
  key=$(ssh-keyscan -t ed25519 "$ip" 2>/dev/null | grep -v '^#' | cut -d' ' -f2- | (cd "$REC" && nix develop -c ssh-to-age))
  [[ "$key" == age1* ]] || { say "${red}Couldn't get the Droplet's key (got '$key').${off}"; exit 1; }
  say "The Droplet's age key: $key"
  /usr/bin/sed -i '' "s|^  - &recorder age1.*|  - \&recorder $key|" "$REC/.sops.yaml"
  (cd "$REC" && run nix develop -c sops updatekeys secrets/recorder.yaml)
  say "Commit recorder/.sops.yaml and recorder/secrets/recorder.yaml (the deploy reads the flake from git)."
  pause
}

step_up_deploy() {
  (cd "$REC" && run nix run .#deploy)
  say "Checking https://api.mctrot.nyc/health:"
  curl -fsS https://api.mctrot.nyc/health || { say "" "${red}No health answer.${off}"; exit 1; }
  say ""
}

step_up_accounts() {
  say "  - On the phone, sign in at https://api.mctrot.nyc/post and add Face ID (the database is new)." \
    "  - Check Overland sends to the same URL and token as before (README.md, \"Location\")." \
    "  - Sign in as a guest on the attempt's page (https://mctrot.nyc/$attempt?backstage) and check the email code arrives (Mailgun)."
  pause
}

step_up_radio() {
  ask show_dir "The show's folder (its name ends in 'radio', e.g. ../jan-2-radio)"
  say "Make the show (README.md, \"Making and uploading the show\"), from recorder/:"
  cmd "nix run .#radio-program -- $show_dir/Program.xlsx $show_dir/Tape.wav --date $(date_of)"
  pause
  (cd "$REC" && run scp "$show_dir"/show-*.flac "$show_dir/program.json" "root@$HOST:/var/lib/mctrot/station/")
  say "Checking the stream:"
  curl -fsSI https://radio.mctrot.nyc/live.mp3 --max-time 10 | head -3 || true
  say "Listen to it too (VLC or the attempt's page)."
  pause
}

step_up_rehearse() {
  say "Rehearse: walk a little with Overland on, order something in the McDonald's app and tap Eaten, post a photo and a voice note, and watch them on https://mctrot.nyc/$attempt?backstage." \
    "Then clear it, from recorder/:"
  cmd "nix run .#wipe"
  say "(Not dislocate: it keeps the orders, and a McDonald's eaten at in a test would count in the attempt.) Then add Face ID again."
  pause
}

step_up_lock() {
  if ! grep -q '^  recorder.routePlan = ../route-plan.gpx;' "$REC/host/configuration.nix"; then
    say "${red}host/configuration.nix has another route plan (a test walk's?). Put recorder.routePlan back to ../route-plan.gpx first.${off}"
    exit 1
  fi
  say "Take a Volume snapshot in the DigitalOcean console."
  pause
  /usr/bin/sed -i '' 's/^  recorder.live = false;/  recorder.live = true;/' "$REC/host/configuration.nix"
  say "recorder.live is now true in host/configuration.nix. Commit it; then it deploys."
  pause
  (cd "$REC" && run nix run .#deploy)
}

step_up_live() {
  local base="/$attempt" file="$ROOT/website/_redirects"
  if grep -q '^/live/\*  /live.html  200$' "$file"; then
    /usr/bin/sed -i '' "s|^/live/\*  /live.html  200\$|/live    $base         302!\\
/live/*  $base/:splat  302!|" "$file"
  fi
  grep -q "^/live    $base " "$file" || { say "${red}website/_redirects doesn't send /live to $base.${off}"; exit 1; }
  say "website/_redirects now sends /live to $base. In devenv shell: build-website, then commit and push."
  pause
}

# --- Down: archive the attempt, then retire the recorder ----------------------

down_steps=(
  "snapshot|a last Volume snapshot"
  "download|the database and media on the laptop"
  "dump|the replay's ingredients in recorder/export/"
  "export|the replay's archive.json and media"
  "replay|the attempt's page becomes its replay"
  "live|/live back to the message"
  "publish|the replay on the site"
  "retire|the Droplet and the Volume deleted"
  "clear|the server code out of the repo"
)

step_down_snapshot() {
  say "Take a Volume snapshot in the DigitalOcean console."
  pause
}

step_down_download() {
  local db media
  db="$REC/$(slug)-$(date_of)-prod.sqlite"
  media="$REC/$(slug)-$(date_of)-media"
  run ssh "root@$HOST" 'nix shell nixpkgs#sqlite -c sqlite3 /var/lib/mctrot/db/recorder.sqlite ".backup /tmp/final.sqlite"'
  run scp "root@$HOST:/tmp/final.sqlite" "$db"
  run rsync -a "root@$HOST:/var/lib/mctrot/media/" "$media/"
  say "Database: $db (gitignored)" "Media: $media/ (untracked: don't commit it whole)"
}

step_down_dump() {
  local dir="$REC/export/$attempt"
  mkdir -p "$dir"
  say "Into recorder/export/$attempt/:"
  (cd "$REC" && nix run .#route-plan -- route-plan.gpx >"$dir/route-plan.json")
  cp "$REC/route-plan.gpx" "$dir/route-plan.gpx"
  say "  route-plan.json and .gpx: written"
  # A snapshot is dated when something changed, so the newest one up to the
  # day is how McDonald's stood going into it.
  local f snapshot=""
  for f in "$ROOT"/mcdonalds-locations/manhattan/*.geojson; do
    [[ "$(basename "$f" .geojson)" > "$(date_of)" ]] || snapshot="$f"
  done
  [ -f "$snapshot" ] || { say "${red}No snapshot in mcdonalds-locations/manhattan/ from before $(date_of).${off}"; exit 1; }
  cp "$snapshot" "$dir/mcdonalds-locations.geojson"
  cp "$ROOT/data/macys-herald-square-hours.json" "$dir/"
  say "  mcdonalds-locations.geojson: copied from $(basename "$snapshot")" \
    "  macys-herald-square-hours.json: copied from data/"
  ask show_dir "The show's folder (e.g. ../jan-2-radio)"
  if [ -f "$show_dir/program.json" ]; then
    cp "$show_dir/program.json" "$dir/radio-program.json"
    say "  radio-program.json: copied from $show_dir"
  else
    say "  radio-program.json: copy the show's program.json there"
  fi
  say "  recorded.json: delete GPS points from outside the walk from a copy of $(slug)-$(date_of)-prod.sqlite, then dump it with export/dump-recorded.ts (walk.json, the 3D walk, comes with it)" \
    "  skips.json: only if a McDonald's was skipped (shape: export/zach-rose/2026-11-21/skips.json)"
  pause
  [ -f "$dir/recorded.json" ] || { say "${red}No recorded.json yet.${off}"; exit 1; }
}

step_down_export() {
  run node --experimental-strip-types --disable-warning=ExperimentalWarning \
    "$REC/export/export-archive.ts" "$attempt"
  say "Copy each media file it listed from $(slug)-$(date_of)-media/ into website/$attempt/media/."
  pause
}

step_down_replay() {
  say "In website/$attempt/index.html: set archive: \"archive.json\", archived: \"Archived <today>\" (and disqualified, if so)," \
    "and give it a replay description and its own og.png (website/zach-rose/2026-11-21/ is the model)."
  pause
  grep -q 'archive: "archive.json"' "$ROOT/website/$attempt/index.html" ||
    { say "${red}website/$attempt/index.html isn't set to replay its archive.${off}"; exit 1; }
}

step_down_live() {
  local file="$ROOT/website/_redirects"
  if grep -q '^/live .*302!$' "$file"; then
    /usr/bin/sed -i '' '/^\/live\/\* .*302!$/d' "$file"
    /usr/bin/sed -i '' 's|^/live .*302!$|/live/*  /live.html  200|' "$file"
  fi
  say "website/_redirects: /live shows live.html again." \
    "Point website/live.html's message at the replay, and add the attempt to website/results.html."
  pause
}

step_down_publish() {
  say "In devenv shell: build-website, commit, push. Then check https://mctrot.nyc/$attempt replays the day."
  pause
}

step_down_retire() {
  say "Deleting the Droplet and the Volume can't be undone. The snapshot is the only copy left on DigitalOcean."
  confirm retire
  say "In the DigitalOcean console: delete the Droplet 'recorder' and the Volume 'recorder-data' (keep the last snapshot a while)." \
    "In Namecheap: remove the 'recorder' A/AAAA records, or leave them."
  pause
}

step_down_clear() {
  local sha
  sha=$(git -C "$ROOT" rev-parse --short HEAD)
  say "Last commit with the full recorder: $sha. README.md's \"Full recorder at\" will say so," \
    "then everything in recorder/ but export/, README.md and this script is removed (git rm; it stays in history)."
  confirm clear
  /usr/bin/sed -i '' "s|^Full recorder at: .*|Full recorder at: \`$sha\` ($attempt). Update this after each attempt.|" "$REC/README.md"
  (cd "$REC" && git ls-files | grep -v -e '^export/' -e '^README.md$' -e '^lifecycle.sh$' | xargs git rm -q --)
  say "Commit it."
  pause
}

# --- Commands -----------------------------------------------------------------

usage() {
  say "usage: recorder up|down <mctrotter>/<date>" \
    "       recorder status|abort" \
    "(recorder is the devenv script; or run recorder/lifecycle.sh)"
  exit 2
}

load
case "${1:-}" in
  up | down)
    want=$1 for=${2:-}
    [[ "$for" =~ ^[a-z0-9]+(-[a-z0-9]+)*/[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || usage
    if [ -f "$STATE" ] && { [ "$direction" != "$want" ] || [ "$attempt" != "$for" ]; }; then
      say "${red}A '$direction' for $attempt is in progress.${off} Finish it, or: recorder abort"
      exit 1
    fi
    if [ -f "$STATE" ]; then
      say "Resuming $direction for $attempt."
    else
      direction=$want attempt=$for
      save
    fi
    trap 'exit 130' INT
    # shellcheck disable=SC2154
    trap 'rc=$?; if [ "$rc" -ne 0 ] && [ -f "$STATE" ]; then say "" "Stopped. Progress is kept in $STATE; run the same command to resume."; fi' EXIT
    if [ "$direction" = up ]; then steps=("${up_steps[@]}"); else steps=("${down_steps[@]}"); fi
    run_steps
    rm -f "$STATE"
    say "" "${green}${bold}$direction for $attempt: all done.${off}"
    ;;
  status)
    if [ ! -f "$STATE" ]; then say "Nothing in progress."; exit 0; fi
    say "${bold}$direction${off} for $attempt${ip:+ (Droplet $ip)}"
    if [ "$direction" = up ]; then steps=("${up_steps[@]}"); else steps=("${down_steps[@]}"); fi
    for entry in "${steps[@]}"; do
      name=${entry%%|*}
      if is_done "$name"; then say "  ${green}✓${off} $name"; else say "  · $name"; fi
    done
    ;;
  abort)
    if [ ! -f "$STATE" ]; then say "Nothing in progress."; exit 0; fi
    "$0" status
    say "" "Aborting forgets this progress. It undoes nothing: a Droplet or Volume already made is still there, still billed."
    confirm abort
    rm -f "$STATE"
    say "Forgotten."
    ;;
  *) usage ;;
esac

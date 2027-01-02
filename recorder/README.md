# recorder

The ephemeral server behind a McTrot attempt's live page
(mctrot.nyc/<mctrotter>/<date>, e.g.
[/zach-rose/2027-01-02](https://mctrot.nyc/zach-rose/2027-01-02)): location tracking, posts from the road, and
the radio station during the attempt, then an archive for the website
afterward.

Everything about the machine is in this folder's Nix flake. See
`CLAUDE.md` for the decisions and conventions, and the design doc linked
there for the full picture.

It ran for McTrot 5 (November 21, 2026; the replay is
[/zach-rose/2026-11-21](https://mctrot.nyc/zach-rose/2026-11-21)), was
removed from the repo afterwards (`d723327`), and was brought back from
`12fa38c` for the Jan 2, 2027 attempt. Between attempts only `export/`
and this README need to stay: see "Event lifecycle".

## Event lifecycle

Each attempt goes through the same steps, and `lifecycle.sh` walks
through them: it runs the steps that are commands and prints and waits on
the ones that need a person (the DigitalOcean and Namecheap consoles, the
phone, a test walk). Steps that can't be undone ask you to type a word
first.

```
recorder up zach-rose/2027-01-02     # before: bring it up
recorder down zach-rose/2027-01-02   # after: archive, retire
recorder status                      # how far it got
recorder abort                       # forget the progress
```

Progress is kept in `recorder/.lifecycle` (gitignored): stop at any
point, or let a step fail, and the same command resumes where it left
off. Finishing deletes it; `abort` deletes it too and undoes nothing.
Only one run at a time. `recorder` is the devenv script; outside
`devenv shell`, run `recorder/lifecycle.sh` the same way.

**Up:** code (restore the server if it's gone, `recorder.live` off) → page (`new-attempt`) → route plan (after a
`run-all`, for the latest McDonald's) → Droplet,
Volume and firewall → DNS → install → re-key the secrets for the new
host key → deploy → accounts (Face ID, Overland, guest email) → radio →
rehearse, then wipe → lock (`recorder.live` on, snapshot).

An attempt has one address, for good: `/<mctrotter>/<date>`. `/live` is only a
page about past attempts and never points to one that's on.

**Down:** snapshot → download the database and media → dump the replay's
ingredients into `export/<mctrotter>/<date>/` → `export-archive` → make
the page its replay (`archive: "archive.json"`, same address) →
the Results page and `/live`'s message → publish → delete the Droplet and Volume → clear the
server code out of `recorder/`, keeping `export/`, this README and
`lifecycle.sh`.

Claude never pushes: commits and pushes are yours.

Full recorder at: `12fa38c` (McTrot 5). Update this after each attempt.

## How it went (McTrot 5)

It worked well. The media encoder had some hiccups and could use more
stress testing and robustness improvements.

What the worker's log showed afterwards: three crashes at startup, all on
Nov 16, during deploys that bumped the schema version. The worker opened the
database just before the API replaced it. systemd restarted it 5 seconds
later. It didn't crash again, and event day's five jobs (all photos) worked
first time. The worker now waits for the API's database (`openDbWhenReady`
in `api/src/db.ts`).

That log couldn't show failed encodes: it said "job done" for those too, so
any on Nov 16 are unknown. Each job now logs its post, type, attempt and
how it ended, with the reason if it failed.

It was delightful to have the whole machine in one NixOS configuration (a
single flake), one piece of cloud infrastructure, and only one external
dependency: Mailgun, for sending emails. (The weather came from
Open-Meteo's free API, which needs no account.)

## Try it locally

```
cd recorder
nix run .#vm          # boots the recorder in QEMU
curl localhost:8080   # in another terminal: "hello from mctrot (local VM)"
```

The VM's console login is `root` / `recorder` (local VM only). Quit QEMU
with `Ctrl-a x`.

## The real server (step 2)

The flake describes the Droplet completely; these are the only clicks
outside it. Do them once, in this order.

**1. DigitalOcean console**

- **Droplet:** region NYC (any NYC datacenter), image Ubuntu 24.04 or
  Debian 12 (it gets replaced), 2–4 GB RAM (nixos-anywhere needs at least
  ~1.5 GB to switch kernels), IPv6 on, authentication: SSH key
  `zach@windmountainsoftware.com` (`~/.ssh/id_ed25519.pub`). Name it
  `recorder`.
- **Volume:** 20–50 GB, same datacenter, attached to the Droplet, name
  exactly `recorder-data`, "Automatically Format & Mount", ext4. The name
  is baked into `host/digitalocean.nix` as
  `/dev/disk/by-id/scsi-0DO_Volume_recorder-data`.
- **Cloud Firewall** on the Droplet: inbound TCP 80 and 443 from anywhere,
  TCP 22 from my IP only. Outbound: everything.

**2. Namecheap, Advanced DNS** (before Caddy first starts, so Let's
Encrypt can reach the names on port 80)

| Type | Host | Value |
| --- | --- | --- |
| A | `recorder` | the Droplet's IPv4 |
| AAAA | `recorder` | the Droplet's IPv6 (optional) |
| CNAME | `api` | `recorder.mctrot.nyc.` |
| CNAME | `radio` | `recorder.mctrot.nyc.` |
| CNAME | `media` | `recorder.mctrot.nyc.` |

Check with `dig +short api.mctrot.nyc` before installing.

**3. Install NixOS** (wipes the Droplet's own disk; the Volume isn't
touched because it's not in `host/disko.nix`)

```
cd recorder
nix run .#install -- <droplet-ipv4>
```

Builds on the Droplet, so no Linux builder is needed on the Mac. The box
reboots into NixOS; the old host key is gone, so drop it with
`ssh-keygen -R <droplet-ipv4>`.

**4. Demo**

```
curl https://api.mctrot.nyc          # hello from mctrot
ssh root@recorder.mctrot.nyc df -h /var/lib/mctrot   # the Volume
```

**Later changes:** `nix run .#deploy` (defaults to
`root@recorder.mctrot.nyc`; pass another `user@host` to override). A bad
deploy rolls back with `nixos-rebuild switch --rollback` on the box, or by
picking the previous generation in the GRUB menu from the Droplet console.

## The API (step 3)

`api/` is a Node 26 TypeScript service (Fastify, better-sqlite3). Node runs
the `.ts` files directly; `tsc` only type-checks. On the box it runs as
`mctrot-api.service` (user `mctrot`) behind Caddy at `api.mctrot.nyc`, with
its database at `/var/lib/mctrot/db/recorder.sqlite` on the Volume.

```
curl https://api.mctrot.nyc/health   # version = git commit, database, secrets
```

**Working on it locally**

```
cd recorder/api
nix develop ..          # Node 26, sops, ssh-to-age
npm install
npm test && npx tsc     # tests and type-check
npm run dev             # http://localhost:3000/health
```

`nix build .#api` (from `recorder/`) builds the same package the server
runs, tests included.

**After changing dependencies** (`package-lock.json`), update
`npmDepsHash` in `api/package.nix`:

```
nix run --inputs-from . nixpkgs-darwin#prefetch-npm-deps -- api/package-lock.json
```

(If you forget, the build fails with a hash mismatch showing the right
value.) npm blocks dependency install scripts by default; native packages
need `npm install-scripts approve <pkg>`, and their build in
`package.nix`.

**Logs:** `ssh root@recorder.mctrot.nyc journalctl -u mctrot-api -f`

## Secrets

Secrets live encrypted in `secrets/recorder.yaml`, readable by my SSH key
(`~/.ssh/id_ed25519`) and the Droplet's SSH host key (see `.sops.yaml`).
The box decrypts them at boot into `/run/secrets/`; services get them as
systemd credentials.

```
cd recorder
nix develop
sops secrets/recorder.yaml                                   # edit
sops decrypt --extract '["ingest-token"]' secrets/recorder.yaml   # read one
```

A new secret also needs an entry in `host/secrets.nix` and a
`LoadCredential` line on the service that uses it.

**After reinstalling the Droplet** its host key changes, so it can no
longer decrypt. Get the new key and re-encrypt:

```
ssh-keyscan -t ed25519 recorder.mctrot.nyc | grep -v '^#' | cut -d' ' -f2- | ssh-to-age
# put the result in .sops.yaml as &recorder, then:
sops updatekeys secrets/recorder.yaml
```

## Location (step 4)

My phone runs [Overland](https://github.com/aaronpk/overland-ios), which
posts batches of GPS points to `POST /ingest`. Points are keyed by the
phone's timestamp, so retried and late batches never store anything twice.

**Overland settings**

| Setting | Value |
| --- | --- |
| Receiver endpoint | `https://api.mctrot.nyc/ingest` |
| Access token | `sops decrypt --extract '["ingest-token"]' secrets/recorder.yaml` |
| Points per batch | 10 |
| Send interval | 30 s |

Overland never shows an error for a wrong token or a down server: it
keeps the batch and retries. **If its queue count keeps growing, check the
token and `/health`.** Nothing is lost; the queue uploads once fixed.

**Checking what arrived** (the token guards it: it's my location)

```
TOKEN=$(sops decrypt --extract '["ingest-token"]' secrets/recorder.yaml)
curl -s "https://api.mctrot.nyc/debug/points?last=10" -H "Authorization: Bearer $TOKEN"
ssh root@recorder.mctrot.nyc journalctl -u mctrot-api -f | grep ingest   # stored/duplicates/skipped per batch
```

## Data: schema changes, wiping, going live

Everything the recorder records lives on the Volume under
`/var/lib/mctrot`. There are no migrations: the schema is
`api/src/schema.ts`, and when `SCHEMA_VERSION` changes the API moves the
old database aside as a dated `.bak` and starts empty.

**Back to fresh out of the box:**

```
nix run .#wipe
```

Lists what's on the Volume, asks you to type `wipe`, stops the services
that use it, empties it, and starts them again. Config, secrets, SSH keys
and HTTPS certificates are untouched, and so is the radio show
(`station/`), which isn't event data. Overland's queue on the phone isn't:
anything still waiting there uploads after the wipe.

**Making a test walk look like Manhattan:**

```
nix run .#dislocate
```

Moves every recorded point so the walk is centered on Union Square
(40.735556, -73.990556), keeping its shape and distances. It shows the
point count, where the walk is now and how far it would move, asks you to
type `dislocate`, then stops the API, moves the points in one transaction
and starts the API again (even if the move fails). Overland queues
meanwhile. Running it twice moves nothing the second time. Points that
arrive afterwards, including Overland's queue, land where they were really
recorded.

**Before the event:** set `recorder.live = true` in
`host/configuration.nix` and deploy. Then `wipe` and `dislocate` refuse,
and a schema change stops the API instead of setting the database aside.

## The curtain

Until `recorder.curtain` (`host/configuration.nix`; 4:40 AM on the day),
the attempt's page shows the public a countdown, and `/live` and
`/guests/feed` answer 403 to anyone but me. It rises by itself, on the
page and the API: nothing to deploy. The page has the same time as
`curtain` in its `index.html`; change both together. There's no override
besides changing the time and deploying.

To see the real page before then, open it with `?backstage`, in a browser
signed in at `https://api.mctrot.nyc/post`. (On an iPhone, the home-screen
app's sign-in doesn't count in Safari: sign in there too.) It lasts until
the tab is closed. From curl, send the ingest token.

Not covered: media files, by their unguessable addresses, and the radio.
Clear test data with `wipe` before the curtain rises, or everyone sees it.
`dislocate` isn't enough: it keeps the orders, and a McDonald's eaten at in a
test would count in the attempt.

## /live (step 5)

`GET https://api.mctrot.nyc/live` is public once the curtain is up (any origin, never cached):
the latest point, and the server's clock so the page can show how old it
is. Its shape is `api/src/live.ts`; `api/live.schema.json` is generated
from it with `npm run schema` (a test fails when it's stale), and
`website/src/Live.elm`'s decoder follows it.

The page is the attempt's `website/<mctrotter>/<date>/index.html` (made
by `new-attempt`) + `website/src/Live.elm`, built into `website/build/`
by `website/build.sh` like the rest of the site. It draws on the simulator's Manhattan
map: `website/src/Projection.elm` turns latitude/longitude into that
map's coordinates (EPSG:2263, rotated 29°), and `ProjectionTest` checks
every McDonald's lands on its dot.

To try the page against a local API:

```
cd recorder/api && nix develop .. -c npm run dev     # API on :3000
serve-website                                         # in devenv, then:
# http://localhost:8000/<mctrotter>/<date>?api=http://localhost:3000
```

## Attempts and visits (step 6)

> **Attempts are set aside for now** (`USE_ATTEMPTS = false` in
> `api/src/live.ts`): `/live` counts every McDonald's eaten at and draws
> every recorded GPS point as the walked path, attempt or not. Starting and
> stopping attempts still works and `/live` still reports the latest; set
> `USE_ATTEMPTS` back to true to limit meals and the path to it.

An attempt is a start and a stop time; `/live` shows the running attempt
(or the last one), and only what was eaten inside it counts.

A **visit** is an order that was eaten (DESIGN.md, "Visits"). An order is a
receipt from the McDonald's app, or is made by hand when none comes; the
upload page shows a card for each until it's answered **Eaten** or **Not
Eaten**. With curl and the ingest token:

```
TOKEN=$(sops decrypt --extract '["ingest-token"]' secrets/recorder.yaml)
api() { curl -s -H "Authorization: Bearer $TOKEN" "https://api.mctrot.nyc$1" "${@:2}"; echo; }
json() { api "$1" -H "Content-Type: application/json" -d "$2"; }
api /attempts/start -X POST
json /orders '{"id":"test-1","storeId":"4825"}'       # by hand
api /orders                                           # the cards, and the stores
json /answers '{"orderId":"test-1","eaten":true}'     # or false
api /orders/test-1 -X DELETE                          # by hand only
api /attempts/stop -X POST
curl -s https://api.mctrot.nyc/live    # attempt, stores, visits
```

**The route plan** is a GPX: the simulator's GPX download, saved as
`route-plan.gpx` here. Each waypoint carries a `<mctrot:stop>` extension
(mcdId, which is McDonald's national store number; address; planned
arrive/depart) that other GPX apps ignore.
Point `recorder.routePlan` at it in `host/configuration.nix` and deploy;
the build converts it to the JSON the API reads (`tools/route_plan.py`).
Without a route plan, the API has no stores and no tap can match.

```
nix run .#route-plan -- route-plan.gpx   # check it first: the JSON the API would get
```

**A test walk with your own stores:** hand-write a GPX with a waypoint
per store and point `recorder.routePlan` at it:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="by hand" xmlns="http://www.topografix.com/GPX/1/1">
  <wpt lat="40.7362" lon="-73.9903"><name>Coffee 1</name><desc>10 Union Sq E</desc></wpt>
  <wpt lat="40.7381" lon="-73.9881"><name>Coffee 2</name></wpt>
</gpx>
```

For receipts and the 3D walk, keep `<mctrot:stop>`, which has the store
number: `test-walk.gpx` is two stores cut from the real plan.
Without it, a waypoint's id is its position in the file and
its address is its `<desc>` (the converter warns). The `/live` page draws
whatever stores the plan has; ones outside Manhattan are off its map,
but the visit count still works.

## The live 3D walk

`https://mctrot.nyc/walk/?live` (and, for the test walk on January 1,
`/zach-rose/2027-01-01`, in `website/_redirects`) is the walk in 3D (`walk3d/`), 20 minutes
behind. An attempt has it at `/<mctrotter>/<date>/3d`, with a tab to it. The **walker** (`mctrot-walker`,
`api/src/walk.ts`) works it out every 10 s from the GPS and the orders: the
way along the sidewalks, and when the trotter really went into each
McDonald's and came out. It keeps what it has shown and never changes it;
`GET /walk` gives it out, and `GET /walk?after=<ms>` just what's new.

- **It begins** 90 s before the first McDonald's ordered from. Six hours
  without an order, and the next one begins a new walk.
- **It ends** when the last store in the plan is eaten at, at
  `/attempts/stop`, or 90 minutes after the last McDonald's.
- **The count** goes up at Eaten, 20 minutes behind like the rest.
- **When GPS is more than 20 minutes late** the trotter stands still, then
  jogs to catch up. On November 21 that would have happened twice.
- **The wind** is the real one, halved between the buildings, and blows the
  rain and snow the right way across the streets.
- **The haze** is from the reported visibility: in fog, the far towers go.
- **The pavement** is as wet, or as white, as the weather readings make it
  (`api/src/pavement.ts`): rain fills it, runs off and dries with the sun,
  wind and humidity; snow lies if it's cold, and melts. Each
  weather fetch brings the two days before too, so a new database knows about
  last night's rain. Streets are never plowed and sidewalks are never shoveled.
- **The numbers over it** (`walk3d/hud.js`) are for the moment on show: the
  count, the McDonald's they're at or going to, orders, miles, pace, time
  inside, and the weather. Jogging is from the phone's own speed, 3 m/s or more
  for 20 s (`JOG` in `walk.ts`).
- **Keep Overland on** for a couple of minutes after the last Eaten: the walk
  ends once there's GPS from after it.
- The curtain covers it. `wipe` and `dislocate` clear it.
- Its map is `walk-map/`, kept in git: `bake-walk3d` (part of `run-all`)
  writes it. The code it shares with the page is `../walk3d/`'s `snap.js`,
  `stops.js` and `track.js`.
- `export/dump-recorded.ts` saves it as `walk.json`, for a replay.

Try it with November 21, played back as it came in, through this same code
(`tools/rehearse-walk.ts`):

```
rehearse-walk 8:30     # in devenv shell: it's 8:30 AM that day
preview-walk3d         # in another: then http://localhost:8010/?live
```

```
ssh root@recorder.mctrot.nyc journalctl -u mctrot-walker -f
```

## The upload page (posting from the road)

`https://api.mctrot.nyc/post`, served by the API from `post/` (plain HTML
and JS, no build step). At the top, a card for each order waiting for
**Eaten** or **Not Eaten**; it looks for new receipts every 15 s while open.
Then three buttons: **No receipt?** (makes the card by hand), **Post** (text)
and **Upload** (photos, video, voice).

**Setting up a phone, once:**

1. Open `https://api.mctrot.nyc/post`, open "Use the ingest token
   instead", and paste the token
   (`sops decrypt --extract '["ingest-token"]' secrets/recorder.yaml`).
2. Tap **Add Face ID to this phone**.
3. Share → **Add to Home Screen**.

From then on, **Sign in with Face ID**; a session lasts 180 days. The
token always works as a fallback.

**The outbox:** every tap goes into IndexedDB on the phone first, with its
own id and the time I tapped, and is sent from there until the server
confirms it: on every tap, on reopening the page, on coming back online,
and every 5 s. Each item shows *Waiting for signal* (or *Waiting to send*, when the
server can be reached), *Sending…*,
*Uploading 45% · 12 of 26 MB*, *Processing on server*, *Sent ✓* or
*Failed* (with Retry and Discard), and the home-screen icon shows a badge
with what hasn't reached the server. Being signed out never loses
anything; it waits until you sign in again. Answers and text posts send in
their own lane, so a long video upload never holds them up. Uploads only
happen while the page is open (iOS has no background sync for web apps).

## Uploads: photos, video, voice (step 10)

**Upload** takes a photo, video or voice note (on iPhone: the camera,
Photos or Files), up to 1 GiB. Files go over tus (`/uploads`), so a
dropped upload resumes where it stopped, even after reopening the page.
A finished upload becomes a *processing* post and a job; the **worker**
(`mctrot-worker`, `api/src/worker.ts`) takes jobs one at a time, at low
priority (`Nice=19`, half a CPU, idle I/O) so it can't starve the radio:

| Upload | Becomes | With |
| --- | --- | --- |
| Photo (HEIC, JPEG, …) | `full.jpg`, ~1600 px long side | `thumb.jpg`, ~400 px |
| Video | `video.mp4`, H.264, 720p short side, plays while loading | `poster.jpg` |
| Voice note | `voice.m4a`, AAC | |

All metadata is stripped (a photo's EXIF holds where it was taken), and
photos are turned upright. Results go to `/var/lib/mctrot/media/<post id>/`,
served by Caddy at `https://media.mctrot.nyc/<post id>/…` with permanent
caching; `/live` shows a post once it's processed. A file that fails
three times shows *Failed* with the reason on the page.

```
ssh root@recorder.mctrot.nyc journalctl -u mctrot-worker -f   # what the worker is doing
```

iPhone HEIC photos are grids of ~48 tiles, which libheif refuses by
default (more than 16); the worker lifts that limit for HEIF, since only
I can upload. `api/test/fixtures/tiled.heic` (20 tiles) keeps it tested.

**Secrets:** the session cookie is signed with `session-secret` in
`secrets/recorder.yaml`; passkeys are stored in the database (so `wipe`
removes them: set up Face ID again after a wipe).

### DoubleTake pairs

DoubleTake films the back camera (A) and front camera (B) at once and saves
two videos, `…_A.MOV` and `…_B.MOV`. Upload both, in either order; the
worker pairs any two videos with the same time and length (within 0.1 s)
into one post (`api/src/pairs.ts`), keeping only the A/B letter from the
filenames. It makes two cuts that switch cameras halfway, `ab.mp4` and
`ba.mp4`. A pair starts as AB; switch it on the upload page. Phones see the
cut; wide screens see both clips side by side in one player
(`website/js/pair-player.js`). A DoubleTake clip waits up to 10 minutes for
its partner before showing on its own.

## Weather and sun (step 12)

`mctrot-weather` fetches the current weather for central Manhattan
(40.7831, −73.9712, Central Park near 81st St) from
[Open-Meteo](https://open-meteo.com) every 10 minutes and saves each
reading in the `weather` table (`api/src/weather.ts`). No account or key.
`/live` shows the latest.

Sunrise, sunset, solar noon and civil, nautical and astronomical twilight
for today in New York are calculated from the date and that point
(`api/src/sun.ts`, NOAA's formulas; within a minute of published tables).

```sh
ssh root@recorder.mctrot.nyc systemctl list-timers mctrot-weather   # next run
ssh root@recorder.mctrot.nyc journalctl -u mctrot-weather -n 5      # last fetches
curl -s https://api.mctrot.nyc/live | jq '.weather, .sun'
```

### The sky's colour

`/live` shows the sky's colour overhead and low (10° up) to the NE, NW, SE
and SW, as tiles (a column pinned bottom-left on wide screens), simulated
by `api/src/sky.ts` from the
sun's position and the latest weather: sunlight scattered once through
the air (Rayleigh for blue, Mie for haze from the reported visibility,
ozone for twilight's blue), blended toward a grey or sunset-lit cloud deck
by cloud cover, plus Manhattan's glow at night, shown as an eye adapted to
the light would see it. Worked out at most once a minute. A plausible sky,
not a photograph: deep twilight comes out darker than it really is, and
broken cloud is averaged.

## Radio (steps 7 and 8)

`https://radio.mctrot.nyc/live.mp3` is a real internet radio station: open
it in VLC, Apple Music ("Open Stream URL") or any radio app, or press play
on `/live`. It plays the show on the clock, with each track's artist and
title in the stream and in `/live`'s player (and the phone's lock screen).

### Making and uploading the show

The show comes from a tape and a spreadsheet, in a folder beside the repo's
`recorder/` whose name ends in `radio` so git ignores it (McTrot 5's was
`mctrot-5-radio/`): `Tape.wav`, the tracks back to back, and `Program.xlsx`, whose first
sheet lists the tape's tracks in order and whose second is the program,
the order to play them in (by `#`; 0 is a Break), with the row starting
at the trot's start marked by a Start of 0.

```sh
nix run .#radio-program -- ../<show>-radio/Program.xlsx ../<show>-radio/Tape.wav --date <YYYY-MM-DD>
# with a station ID for the Breaks (default: 5 s of silence):
nix run .#radio-program -- ... --station-id ../<show>-radio/StationID.wav
```

`tools/radio_program.py` finds each track on the tape (the silence nearest
where the sheet's durations put its end), plays the program back to back
from the trot's start, and writes two files next to the spreadsheet:
`show-<hash>.flac`, the whole program as one file (about 4 GB), and
`program.json`, what's on when. It prints both tables to check. Upload
them, the audio first:

```sh
scp ../<show>-radio/show-*.flac ../<show>-radio/program.json root@recorder.mctrot.nyc:/var/lib/mctrot/station/
```

They live on the Volume, not in the deploy. A new `program.json` restarts
Liquidsoap (a path unit watches it), which joins the show wherever the
clock says it is; the API reads it on the next `/live`. No deploy needed.
Liquidsoap and the API both treat a program whose show file isn't there
as off air.

- **Every day:** the show airs daily at the program's time of day, not
  only on its `--date`. Liquidsoap restarts itself a second after each
  day's show ends (a second or two of silence) to line up the next; the
  API's now playing says "before" tomorrow's. Days are 24 hours, so a
  daylight saving change shifts it an hour.
- **Before the show:** a holding loop (ten seconds of synthesized lounge
  music, `station/holding.py`, made when the box is built), titled with the program's
  "On air at 5:00 AM"; **after it:** the same, titled "Off air".
- **A restart** (crash, deploy, new program) cues the file in to now: a
  gap of a second or two, never a drift. `systemctl restart mctrot-radio`
  does it by hand.
- **The on-air log** is Liquidsoap's: every title change is logged as
  `[on air] artist - title` (`journalctl -u mctrot-radio | grep "on air"`).

For players that want a playlist link rather than the stream itself,
`https://radio.mctrot.nyc/live.m3u` and `/live.pls` point at it (browsers
need the stream). `https://radio.mctrot.nyc/` (and `http://`, which
redirects) is a small page listing all three.

- **Liquidsoap** (`mctrot-radio`, `station/program.liq`) plays the show,
  encodes 128 kbps stereo MP3 and sends it to Icecast. Its first start after a Liquidsoap upgrade
  takes about 20 seconds (it type-checks its whole library on one CPU);
  after that a cache in `/var/cache/mctrot-radio` makes restarts quick.
- **Icecast** (`icecast`) serves listeners, on 127.0.0.1 only. Caddy
  passes on `/live.mp3` and nothing else, so Icecast's admin pages aren't
  reachable from outside. Not listed in any public directory.
- Its passwords (`icecast-source`, `icecast-admin`) are sops secrets,
  filled into Icecast's config when the box starts (sops-nix templates),
  never in the Nix store.

```sh
curl -sI https://radio.mctrot.nyc/live.mp3 | head -5     # 200, audio/mpeg
ssh root@recorder.mctrot.nyc journalctl -u mctrot-radio -n 20 --no-pager
ssh root@recorder.mctrot.nyc 'curl -s localhost:8000/status-json.xsl'   # listeners, title
```

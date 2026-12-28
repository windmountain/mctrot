// The whole database schema. There are no migrations: the recorder only
// has to live for one event, so when this changes, bump SCHEMA_VERSION and
// the API starts over with an empty database (see openDb). Once
// `recorder.live` is on (host/configuration.nix), it refuses to instead.
export const SCHEMA_VERSION = 10;

export const SCHEMA = `
  -- Every location fix from the phone, keyed by the phone's timestamp so
  -- retried and out-of-order batches sort themselves out. Which attempt a
  -- point belongs to follows from the attempt's start and stop times.
  create table points (
    ts integer primary key,        -- ms since epoch, phone clock
    lat real not null,
    lon real not null,
    accuracy real,                 -- metres, horizontal
    speed real,                    -- m/s
    battery real,                  -- 0..1
    received_at integer not null   -- ms since epoch, server clock
  ) strict;

  -- A McTrot attempt: open while ended_at is null. At most one is open.
  create table attempts (
    id integer primary key,
    started_at integer not null,   -- ms since epoch, server clock
    ended_at integer               -- ms since epoch; null while running
  ) strict;
  create unique index one_open_attempt on attempts ((1)) where ended_at is null;

  -- Orders made by hand on /post, for when no receipt comes. The rest are
  -- the receipts, below. src/orders.ts puts the two together.
  create table hand_orders (
    id text primary key,           -- from the phone, so retries don't duplicate
    store_id text not null,        -- the plan's: McDonald's national store number
    ts integer not null,           -- ms since epoch, phone clock
    received_at integer not null   -- ms since epoch, server clock
  ) strict;

  -- What became of an order: eaten, or not. No row: not answered yet.
  create table answers (
    order_id text primary key,     -- receipts.id or hand_orders.id
    eaten integer not null check (eaten in (0, 1)),
    store_id text,                 -- which store, if I had to say
    ts integer not null,           -- ms since epoch, phone clock
    received_at integer not null   -- ms since epoch, server clock
  ) strict;

  -- The live 3D walk as it's been shown (src/walk.ts), in metres on
  -- walk3d's grid. Only ever added to.
  create table walk_line (
    ts integer primary key,        -- ms since epoch
    x real not null,
    y real not null,
    curb integer not null          -- 1: up on a sidewalk or in a park; 0: on the road
  ) strict;

  -- When the trotter went into each McDonald's, and came out.
  create table walk_stops (
    arrive integer primary key,    -- ms since epoch
    store_id text not null,        -- McDonald's national store number
    depart integer,                -- null: still inside, as far as anyone knows
    away_x real,                   -- which way they go from the door
    away_y real
  ) strict;

  -- Passkeys allowed to sign in to the upload page (Face ID on my phone).
  create table passkeys (
    id text primary key,           -- credential id, base64url
    public_key blob not null,
    counter integer not null,
    transports text not null,      -- JSON array
    created_at integer not null
  ) strict;

  -- What I post from the road. id comes from the phone's outbox, so a
  -- retried upload can't post twice. Where it was posted is worked out
  -- from the GPS track. A photo, video or voice post is
  -- "processing" until the worker (src/worker.ts) has made its files,
  -- under the media folder in a folder named for the post's id.
  --
  -- DoubleTake records the back and front cameras at once, as two videos
  -- named …_A.MOV and …_B.MOV with the same time and length. The worker
  -- pairs them (src/pairs.ts) into a 'pair' post; the two clips stay as
  -- video posts, paired_into the pair, and are no longer shown on their own.
  create table posts (
    id text primary key,
    ts integer not null,           -- ms since epoch, phone clock (when made)
    type text not null check (type in ('text', 'photo', 'video', 'voice', 'pair')),
    text text,                     -- the text of a text post
    status text not null default 'ready' check (status in ('processing', 'ready', 'failed')),
    error text,                    -- why processing failed
    media_path text,               -- photo: full size; video: .mp4; voice: .m4a
    thumb_path text,               -- photo: ~400 px
    poster_path text,              -- video: a frame
    width integer,
    height integer,
    duration_ms integer,           -- video and voice
    letter text check (letter in ('A', 'B')), -- a video: DoubleTake's camera, from the filename
    paired_into text,              -- a video: the pair post it's part of
    pair_order text check (pair_order in ('AB', 'BA')), -- a pair: which clip comes first
    alt_media_path text,           -- a pair: the other order's cut (media_path is AB's)
    alt_poster_path text,          -- a pair: its poster
    hidden integer not null default 0,
    received_at integer not null
  ) strict;

  -- The weather in central Manhattan (src/weather.ts), fetched every 10
  -- minutes by mctrot-weather. Imperial units, as /live shows them. Open-
  -- Meteo's current conditions update every 15 minutes, so neighbouring
  -- rows can repeat a reading (same observed_at).
  create table weather (
    fetched_at integer primary key, -- ms since epoch, server clock
    observed_at integer not null,  -- ms since epoch: the reading's own time
    temperature_f real,
    feels_like_f real,
    humidity_pct real,
    precipitation_in real,         -- in the reading's 15 minutes
    weather_code integer,          -- WMO code
    cloud_cover_pct real,
    wind_mph real,
    gust_mph real,
    wind_from_deg real,
    is_day integer,
    raw text not null              -- Open-Meteo's whole response, for later
  ) strict;

  -- Media waiting to be processed: one per uploaded file.
  create table jobs (
    id integer primary key,
    post_id text not null unique references posts (id),
    upload_path text not null,     -- the finished upload (tus file store); '' for a pair
    content_type text not null,
    status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
    attempts integer not null default 0,
    error text,
    created_at integer not null,
    updated_at integer not null
  ) strict;

  -- McDonald's receipt emails (src/receipts/), one per Message-ID, only
  -- ones McDonald's really signed. The raw email stays on the box in the
  -- receipts folder and is never exported; nothing about payment is kept
  -- here. A receipt that couldn't be read is kept as 'failed' with why, to
  -- read again after a fix. Each is an order
  -- to answer on /post (src/orders.ts).
  create table receipts (
    id text primary key,           -- the email's Message-ID
    recipient text not null,       -- mcd-<slug>@mctrot.nyc
    sent_at integer not null,      -- ms since epoch, the email's Date
    received_at integer not null,  -- ms since epoch, server clock
    status text not null check (status in ('parsed', 'failed')),
    error text,
    store_name text,               -- e.g. NYC-4040 BROADWY
    store_street text,             -- e.g. 4040 BROADWAY & 170
    store_phone text,              -- digits only
    merchant_id text,              -- e.g. MCD-US-3095
    subtotal_cents integer,
    tax_cents integer,
    total_cents integer,
    raw_path text not null         -- the .eml, under the receipts folder
  ) strict;

  create table receipt_items (
    receipt_id text not null references receipts (id) on delete cascade,
    line integer not null,         -- 0, 1, 2… in the receipt's order
    name text not null,
    qty integer not null,
    price_cents integer not null,  -- for the whole line
    notes text not null default '[]', -- JSON array of rows printed under it
    primary key (receipt_id, line)
  ) strict;
`;

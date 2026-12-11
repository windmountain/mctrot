set -euo pipefail

# Clip the hours of the McDonald's inside Macy's Herald Square (151 W 34th St,
# national store number 25055) to Macy's own hours: it's only really open
# while both are open. Runs after load_mcds.sh and before create_mcd_hours.sh,
# rewriting that store's restauranthours* columns in the mcd table, so the
# mcd_hours view, the TSPTW notebooks and the simulator export all see the
# clipped hours.
#
# Macy's hours come from data/macys-herald-square-hours.json
# (scripts/fetch_macys_hours.sh). Only the weekly hours are applied; the file's
# dated holiday "exceptions" are not, since the hours model is by weekday.
#
# Fails loudly if the store is missing, Macy's has a closed weekday (the hours
# model can't say "closed"), or the two sets of hours don't overlap.

cd "$(dirname "$0")/.."

HOURS=data/macys-herald-square-hours.json
[ -f "$HOURS" ] || { echo "apply_macys_hours: $HOURS is missing; run scripts/fetch_macys_hours.sh" >&2; exit 1; }

psql -h 127.0.0.1 -p 5432 -d mctrot -v ON_ERROR_STOP=1 -v macys="$(cat "$HOURS")" << 'SQL'

CREATE TEMP TABLE macys AS SELECT :'macys'::jsonb AS j;

DO $$
DECLARE
  store CONSTANT text := '25055';
  d text;
  col text;
  listed text;
  m jsonb;
  o int; c int;     -- McDonald's, in minutes; close may run past 1440
  mo int; mc int;   -- Macy's
  lo int; hi int;   -- both open
  clipped text;
  n int;
BEGIN
  SELECT count(*) INTO n FROM mcd WHERE nationalstorenumber = store;
  IF n <> 1 THEN
    RAISE EXCEPTION 'apply_macys_hours: expected one McDonald''s with national store number % (inside Macy''s), found %', store, n;
  END IF;

  FOREACH d IN ARRAY ARRAY['monday','tuesday','wednesday','thursday','friday','saturday','sunday'] LOOP
    col := 'restauranthours' || d;
    EXECUTE format('SELECT %I FROM mcd WHERE nationalstorenumber = $1', col) INTO listed USING store;

    -- McDonald's listed hours, read the way create_mcd_hours.sh reads them.
    IF listed ~ '^\d\d:\d\d - \d\d:\d\d$' THEN
      o := substr(listed, 1, 2)::int * 60 + substr(listed, 4, 2)::int;
      c := substr(listed, 9, 2)::int * 60 + substr(listed, 12, 2)::int;
      IF o = 0 AND c = 0 THEN c := 1440;
      ELSIF c = 0 THEN c := 1440;
      ELSIF c < o THEN c := c + 1440;
      END IF;
    ELSE
      o := 0; c := 1440;
    END IF;

    SELECT j -> 'weekly' -> initcap(d) INTO m FROM macys;
    IF m IS NULL OR jsonb_typeof(m) <> 'object' THEN
      RAISE EXCEPTION 'apply_macys_hours: Macy''s is closed (or has no hours) on %, and the hours model can''t represent a closed day', initcap(d);
    END IF;
    mo := substr(m->>'open', 1, 2)::int * 60 + substr(m->>'open', 4, 2)::int;
    mc := substr(m->>'close', 1, 2)::int * 60 + substr(m->>'close', 4, 2)::int;
    IF mc = 0 THEN mc := 1440; END IF;
    IF mc <= mo THEN
      RAISE EXCEPTION 'apply_macys_hours: Macy''s hours on % (% - %) don''t fit in one day', initcap(d), m->>'open', m->>'close';
    END IF;

    lo := greatest(o, mo);
    hi := least(c, mc);
    IF hi <= lo THEN
      RAISE EXCEPTION 'apply_macys_hours: on %, McDonald''s (%) and Macy''s (% - %) are never both open', initcap(d), listed, m->>'open', m->>'close';
    END IF;

    clipped := to_char(lo / 60, 'FM00') || ':' || to_char(lo % 60, 'FM00') || ' - '
            || to_char(hi / 60 % 24, 'FM00') || ':' || to_char(hi % 60, 'FM00');
    EXECUTE format('UPDATE mcd SET %I = $1 WHERE nationalstorenumber = $2', col) USING clipped, store;
    RAISE NOTICE '%: McDonald''s lists %, Macy''s % - %; using %',
      rpad(initcap(d), 9), coalesce(listed, '(none)'), m->>'open', m->>'close', clipped;
  END LOOP;
END
$$;

SQL

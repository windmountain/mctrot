set -euo pipefail

ogr2ogr -f "PostgreSQL" \
  PG:"dbname=mctrot host=127.0.0.1 port=5432" \
  "data/manhattan-mcdonalds-locations.geojson" \
  -nln mcd \
  -t_srs "EPSG:4326" \
  -lco GEOM_TYPE=geography \
  -lco OVERWRITE=YES;

# mcd_id is McDonald's own national store number, which never changes (a row
# number would, whenever a store opens or closes). Every table, export and
# route plan identifies stores by it.
psql -h 127.0.0.1 -p 5432 -d mctrot -v ON_ERROR_STOP=1 << SQL
  ALTER TABLE mcd ADD COLUMN mcd_id INTEGER;
  UPDATE mcd SET mcd_id = nationalstorenumber::integer;
  ALTER TABLE mcd ALTER COLUMN mcd_id SET NOT NULL, ADD UNIQUE (mcd_id);

  CREATE OR REPLACE VIEW mcisland_mcd AS
  SELECT mcd.* FROM mcd
  JOIN borough ON ST_CONTAINS(borough.the_geog::geometry, mcd.the_geog::geometry)
  AND borough.boroname = 'Manhattan'
SQL
    

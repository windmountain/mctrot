set -euo pipefail

# Fetch Macy's Herald Square store hours into data/macys-herald-square-hours.json.
#
# The McDonald's at 151 W 34th St (national store number 25055) is inside
# Macy's, so it's only really open while Macy's is open, whatever the
# McDonald's API says. scripts/apply_macys_hours.sh clips its hours to these.
#
# One page, once per data refresh. macys.com/robots.txt allows /stores/ for
# general user agents. The user agent is Safari's with "McTrot 1.0 mctrot.nyc"
# on the end, so the request still says who's making it. (Don't use
# /commonlocations/v1/locations/: robots.txt disallows it.)
#
# Fails loudly -- and leaves any previous hours file alone -- if the fetch
# fails or the page no longer looks the way extract_macys_hours.js expects.
#
# Run by fetch.py (see the "script" on that resource in datapackage.json),
# by run-all, or directly.

cd "$(dirname "$0")/.."
mkdir -p data

URL='https://www.macys.com/stores/ny/newyork/herald-square_3.html'
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.3 Safari/605.1.15 McTrot 1.0 mctrot.nyc'

curl --fail --silent --show-error --location --compressed --max-time 30 \
  -A "$UA" \
  -H 'Accept: text/html' \
  "$URL" > data/macys-herald-square-raw.html

node ./scripts/extract_macys_hours.js data/macys-herald-square-raw.html "$URL" \
  > data/macys-herald-square-hours.json.tmp
mv data/macys-herald-square-hours.json.tmp data/macys-herald-square-hours.json

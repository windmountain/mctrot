"""Turn recorder/route-plan.gpx into media/stops.js for salience.html.
Run: python3 media/build-stops.py"""
import csv, html, json, re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
gpx = (root / "recorder/route-plan.gpx").read_text()
locs = {r["id"]: r for r in csv.DictReader(open(root / "website/data/mcd_locations.csv"))}
stops = []
for m in re.finditer(r'<wpt lat="([^"]+)" lon="([^"]+)">(.*?)</wpt>', gpx, re.S):
    body = m.group(3)
    get = lambda tag: html.unescape((re.search(f"<{tag}>(.*?)</{tag}>", body) or [None, ""])[1])
    mcd = get("mctrot:mcdId")
    loc = locs.get(mcd, {})
    stops.append({
        "n": len(stops) + 1, "mcdId": int(mcd), "name": get("name"),
        "address": get("mctrot:address"), "desc": loc.get("longdescription", "").strip(),
        "lat": float(m.group(1)), "lon": float(m.group(2)),
        "arrive": get("mctrot:arrive"), "depart": get("mctrot:depart"),
    })
out = root / "media/stops.js"
out.write_text("window.STOPS = " + json.dumps(stops, indent=1) + ";\n")
print(f"{len(stops)} stops -> {out}")

# Classes from the salience page's export, if saved as media/salience.json.
sal = root / "media/salience.json"
if sal.exists():
    classes = {r["mcdId"]: {"class": r.get("class"), "note": r.get("note", "")} for r in json.load(open(sal))}
    (root / "media/classes.js").write_text("window.CLASSES_BY_ID = " + json.dumps(classes, indent=1, ensure_ascii=False) + ";\n")
    print(f"{len(classes)} classes -> media/classes.js")

import argparse
import json
import re
import sys
from pathlib import Path

from nutrition_interview import FIELDS, PASTED_FILE, TYPED_FILE, parse_number, same_as, save

# Reads the text nutrition_interview.py collected and writes the numbers to
# data/mcd-nutrition.json. Handles both layouts: an item's own page, and the
# nutrition calculator (used for Bacon and Round Egg, which have no page).
#
# The pages print every number at least twice, for screen readers. All the
# copies have to agree, so a misreading, or two different items pasted
# together, is an error rather than a wrong number.

NUMBER = r"(\d[\d,]*(?:\.\d+)?)"
UNITS = {"g": "grams", "mg": "milligrams", "mcg": "microgram"}

# "3grams Protein 3g 3grams", or, for the rest, "Iron: 0.5mg (4 % DV) 0.5milligrams"
SUMMARY = {"protein_g": "Protein", "carbs_g": "Total Carbs", "fat_g": "Total Fat"}
DETAILS = {
    "saturated_fat_g": "Saturated Fat",
    "trans_fat_g": "Trans Fat",
    "cholesterol_mg": "Cholesterol",
    "fiber_g": "Dietary Fiber",
    "sugars_g": "Total Sugars",
    "added_sugars_g": "Added Sugars",
    "vitamin_d_mcg": "Vitamin D",
    "calcium_mg": "Calcium",
    "iron_mg": "Iron",
    "potassium_mg": "Potassium",
    "sodium_mg": "Sodium",
}
# Everything else must be there. Drinks' pages leave these two out.
OPTIONAL = {"fiber_g", "added_sugars_g"}


def find(key, text):
    """Every copy of one number in the text, or [] if it isn't mentioned."""
    if key == "calories":
        return re.findall(NUMBER + r"\s*Cal\.", text)
    unit = key.rsplit("_", 1)[1]
    long = UNITS[unit]
    if key in SUMMARY:
        label = SUMMARY[key]
        mentions = len(re.findall(rf"grams {label}\b", text))
        pattern = rf"{NUMBER}{long} {label}(?: \([^)]*\))? {NUMBER}{unit} {NUMBER}{long}\b"
    else:
        label = DETAILS[key]
        mentions = len(re.findall(rf"\b{label}:", text))
        pattern = rf"\b{label}: {NUMBER}{unit}(?: \([^)]*\))? {NUMBER}{long}\b"
    matches = re.findall(pattern, text)
    if len(matches) != mentions:
        raise ValueError(f"can't read {label}")
    return [copy for match in matches for copy in match]


def parse(text):
    """(facts, missing optional fields). Raises ValueError if it can't be trusted."""
    facts, missing = {}, []
    for key, label in FIELDS:
        copies = {parse_number(copy) for copy in find(key, text)}
        if len(copies) > 1:
            raise ValueError(f"{label} is given as {' and '.join(map(str, sorted(copies)))}")
        if copies:
            facts[key] = copies.pop()
        elif key in OPTIONAL:
            missing.append(key)
        else:
            raise ValueError(f"no {label}")
    return facts, missing


def multiply(facts, count):
    # Rounded, or 3 x 0.1 is 0.30000000000000004.
    return {key: round(n * count, 2) for key, n in facts.items()}


def main():
    parser = argparse.ArgumentParser(description="Turn the pasted nutrition pages into data/mcd-nutrition.json.")
    parser.add_argument("--pasted", type=Path, default=PASTED_FILE)
    parser.add_argument("--out", type=Path, default=TYPED_FILE)
    args = parser.parse_args()

    if not args.pasted.exists():
        sys.exit(f"No {args.pasted}. Run nutrition-interview first.")
    pasted = json.loads(args.pasted.read_text(encoding="utf-8"))
    # Items that were only ever typed in (--type) stay.
    data = json.loads(args.out.read_text(encoding="utf-8")) if args.out.exists() else {}

    failed = False
    # Pages first, then the items that are a number of another one.
    for item, text in sorted(pasted.items(), key=lambda entry: same_as(entry[1]) is not None):
        try:
            if same := same_as(text):
                count, other = same
                if other not in pasted or same_as(pasted[other]) or other not in data:
                    raise ValueError(f"no pasted page for {other}")
                data[item] = multiply(data[other], count)
                missing = []
            else:
                data[item], missing = parse(text)
        except ValueError as err:
            print(f"{item}: {err}", file=sys.stderr)
            failed = True
            continue
        note = f"  (not given: {', '.join(missing)})" if missing else ""
        print(f"{data[item]['calories']:>5} cal  {item}{note}")
    if failed:
        sys.exit("Nothing saved. Paste those again: nutrition-interview \"<item>\"")
    save(args.out, data)
    print(f"Saved {len(data)} items to {args.out}")


if __name__ == "__main__":
    main()

import argparse
import json
import math
import os
import re
import subprocess
import sys
import termios
import tty
import webbrowser
from pathlib import Path

# Opens each menu item's page on McDonald's site, takes whatever is copied
# from it and pasted here, and saves that text as is, by item, to
# data/mcd-nutrition-pasted.json, then runs parse_nutrition.py on it, which
# writes the numbers to data/mcd-nutrition.json. With --type it asks for each number instead, and saves those there directly.
# A person does the copying on purpose: McDonald's terms don't allow
# scraping their site.

DATA = Path(__file__).resolve().parent.parent / "data"
PASTED_FILE = DATA / "mcd-nutrition-pasted.json"
TYPED_FILE = DATA / "mcd-nutrition.json"
SITE = "https://www.mcdonalds.com/us/en-us"
# For items without a page of their own below.
CALCULATOR = f"{SITE}/about-our-food/nutrition-calculator.html"

# What to ask about: the items on the receipts so far (named as printed
# there), then what was eaten in 2025. Each size is its own item. Items
# added in the interview are remembered in the file. With each, its page on
# McDonald's site, if it has one; the interview opens it to read from.
ITEMS = {
    "Apple Slices": "apple-slices",
    "Small French Fries": "small-french-fries",
    "Large Diet Coke®": "diet-coke-medium",  # pick the large there
    "Round Egg": None,
    "Baked Apple Pie": "baked-hot-apple-pie",
    "Chocolate Chip Cookie": "chocolate-chip-cookie",
    "Hash Browns": "hash-browns",
    "4 Piece Chicken McNuggets": "chicken-mcnuggets-4-piece",
    "Honey": "honey",
    "Bacon": None,
    "Quarter Pounder with Cheese": "quarter-pounder-with-cheese",
    "Double Quarter Pounder with Cheese": "double-quarter-pounder-with-cheese",
    "Small Sprite": "sprite-small",
    "Medium Sprite": "sprite-medium",
    "Hot Tea": "hot-tea-small",
    "Dasani Water": "dasani-water",
    # The receipt lists the flavors under these, not in the name.
    "1 Cookie": "chocolate-chip-cookie",
    "3 Pack Of Cookies": None,
}

# The columns of the 2025 spreadsheet, in its order.
FIELDS = [
    ("calories", "Calories"),
    ("protein_g", "Protein (g)"),
    ("carbs_g", "Carbs (g)"),
    ("fat_g", "Total fat (g)"),
    ("saturated_fat_g", "Saturated fat (g)"),
    ("trans_fat_g", "Trans fat (g)"),
    ("cholesterol_mg", "Cholesterol (mg)"),
    ("fiber_g", "Dietary fiber (g)"),
    ("sugars_g", "Total sugars (g)"),
    ("added_sugars_g", "Added sugars (g)"),
    ("vitamin_d_mcg", "Vitamin D (mcg)"),
    ("calcium_mg", "Calcium (mg)"),
    ("iron_mg", "Iron (mg)"),
    ("potassium_mg", "Potassium (mg)"),
    ("sodium_mg", "Sodium (mg)"),
]


class Quit(Exception):
    pass


def ask(prompt):
    try:
        response = input(prompt).strip()
    except (EOFError, KeyboardInterrupt):
        print()
        raise Quit
    if response.lower() == "q":
        raise Quit
    return response


def parse_number(text):
    """A number >= 0, or None if it isn't one. Whole numbers come back as ints."""
    try:
        n = float(text.replace(",", ""))
    except ValueError:
        return None
    if not math.isfinite(n) or n < 0:
        return None
    return int(n) if n.is_integer() else n


def save(path, data):
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def same_as(text):
    """(count, item) if the text says an item is some number of another one,
    like "= 3 x Chocolate Chip Cookie"; None if it's a pasted page."""
    match = re.fullmatch(r"= (\d+) x (.+)", text)
    return (int(match[1]), match[2]) if match else None


def read_same(response, item, data):
    """What to save for "3 x chocolate chip cookie", or just "chocolate chip
    cookie". Raises ValueError with what's wrong with it."""
    match = re.fullmatch(r"(?:(\d+)\s*[x×*]\s*)?(.+)", response.strip(), re.IGNORECASE)
    if not match:
        raise ValueError("Type it like 3 x Chocolate Chip Cookie.")
    count = int(match[1] or 1)
    if count < 1:
        raise ValueError("It has to be at least 1 of something.")
    plain = lambda name: re.sub("[®™]", "", name).strip().lower()
    # Only pasted pages, so these can't go in circles.
    names = {plain(name): name for name, text in data.items() if name != item and not same_as(text)}
    name = names.get(plain(match[2]))
    if not name:
        raise ValueError(f"There's no pasted {match[2]}. There's: {', '.join(names.values()) or 'nothing yet'}.")
    return f"= {count} x {name}"


def ask_same(item, data, path):
    """Saves that an item is some number of another. False if it was left blank."""
    while True:
        response = ask("  Same as what? Like 3 x Chocolate Chip Cookie (Enter to paste instead): ")
        if response == "":
            return False
        try:
            data[item] = read_same(response, item, data)
        except ValueError as err:
            print(f"  {err}")
            continue
        save(path, data)
        print(f"  Saved: {item} {data[item]}")
        return True


def page(item):
    slug = ITEMS.get(item)
    return f"{SITE}/product/{slug}.html" if slug else CALCULATOR


# Around each paste, once asked to (bracketed paste mode), terminals send
# these. So a paste's own line breaks can't be mistaken for the Enter key.
PASTE_START, PASTE_END = b"\x1b[200~", b"\x1b[201~"


class Terminal:
    """Reads single keys and whole pastes. Without this, macOS cuts pasted
    lines off at 1024 characters."""

    def __enter__(self):
        self.fd = sys.stdin.fileno()
        self.before = termios.tcgetattr(self.fd)
        tty.setcbreak(self.fd, termios.TCSADRAIN)
        self.buffer = b""
        print("\x1b[?2004h", end="", flush=True)
        return self

    def __exit__(self, *_):
        print("\x1b[?2004l", end="", flush=True)
        termios.tcsetattr(self.fd, termios.TCSADRAIN, self.before)

    def more(self):
        chunk = os.read(self.fd, 65536)
        if not chunk:
            raise Quit
        self.buffer += chunk

    def read(self):
        """("paste", text) or ("key", character)"""
        while True:
            # A marker can arrive in pieces.
            while not self.buffer or (
                len(self.buffer) > 1 and self.buffer != PASTE_START and PASTE_START.startswith(self.buffer)
            ):
                self.more()
            if self.buffer.startswith(PASTE_START):
                while PASTE_END not in self.buffer:
                    self.more()
                raw, self.buffer = self.buffer[len(PASTE_START):].split(PASTE_END, 1)
                text = raw.decode("utf-8", errors="replace")
                return "paste", text.replace("\r\n", "\n").replace("\r", "\n").strip()
            key, self.buffer = self.buffer[:1], self.buffer[1:]
            if key == b"\x1b" and not self.buffer:
                self.more()
                self.buffer = key + self.buffer
                continue
            return "key", key.decode("ascii", errors="replace")


def collect(item, data, path):
    """Saves what's pasted for one item. Returns "next", "back" or "same"."""
    if item in data and same_as(data[item]):
        print(f"  Already have: {item} {data[item]}. Pasting replaces that.")
    elif item in data:
        print(f"  Already have {len(data[item]):,} characters. Pasting replaces them.")
    print("  Paste: ", end="", flush=True)
    fresh = True
    try:
        with Terminal() as terminal:
            while True:
                kind, value = terminal.read()
                if kind == "paste" and value:
                    data[item] = value if fresh else data[item] + "\n" + value
                    fresh = False
                    save(path, data)
                    print(f"saved {len(value):,} characters, {value.count(chr(10)) + 1} lines.")
                    if "calories" not in value.lower():
                        print("  Careful: that doesn't mention calories.")
                    same = [other for other, text in data.items() if other != item and text == data[item]]
                    if same:
                        print(f"  Careful: that's exactly what you pasted for {same[0]}.")
                    print("  Enter for the next item, or paste more: ", end="", flush=True)
                elif kind == "key" and value in ("\r", "\n"):
                    print()
                    return "next"
                elif kind == "key" and value == "x" and item in data:
                    del data[item]
                    fresh = True
                    save(path, data)
                    print("deleted.\n  Paste: ", end="", flush=True)
                elif kind == "key" and value == "=":
                    print()
                    return "same"
                elif kind == "key" and value == "b":
                    print()
                    return "back"
                elif kind == "key" and value in ("q", "\x04"):
                    raise Quit
    except (Quit, KeyboardInterrupt):
        print()
        raise Quit


def type_in(item, data, path):
    facts = data.get(item, {})
    i = 0
    while i < len(FIELDS):
        key, label = FIELDS[i]
        hint = f" [{facts[key]}]" if key in facts else ""
        response = ask(f"  {label}{hint}: ")
        if response.lower() == "s":
            return
        if response.lower() == "b":
            i = max(0, i - 1)
            continue
        if response != "":
            n = parse_number(response)
            if n is None:
                print("  That's not a number. Digits only, like 12 or 0.5.")
                continue
            facts[key] = n
            # In the spreadsheet's order, whatever order they were answered in.
            data[item] = {k: facts[k] for k, _ in FIELDS if k in facts}
            save(path, data)
        i += 1


def main():
    parser = argparse.ArgumentParser(description="Collect the nutrition facts of McDonald's menu items, one at a time.")
    parser.add_argument("items", nargs="*", metavar="ITEM", help="ask only about these, even if already done")
    parser.add_argument("--all", action="store_true", help="ask about items that are done again too")
    parser.add_argument("--type", action="store_true", help="type in each number instead of pasting the page's text")
    parser.add_argument("--no-browser", action="store_true", help="don't open each item's page on McDonald's site")
    parser.add_argument("--file", type=Path, help="save here instead of in data/")
    args = parser.parse_args()
    if not args.type and not sys.stdin.isatty():
        parser.error("pasting needs a terminal")

    path = args.file or (TYPED_FILE if args.type else PASTED_FILE)
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    known = list(ITEMS) + [item for item in data if item not in ITEMS]
    by_lower = {item.lower(): item for item in known}

    def is_done(item):
        if args.type:
            return all(key in data.get(item, {}) for key, _ in FIELDS)
        return item in data

    def interview(item):
        print(f"  {page(item)}")
        if not args.no_browser:
            webbrowser.open(page(item))
        if args.type:
            return type_in(item, data, path)
        while (result := collect(item, data, path)) == "same":
            if ask_same(item, data, path):
                return "next"
        return result

    if args.items:
        todo = [by_lower.get(item.lower(), item) for item in args.items]
    else:
        todo = [item for item in known if args.all or not is_done(item)]

    print(f"{len(todo)} items to do.")
    if args.type:
        print("Enter keeps the number in [brackets] (or leaves it blank with none).")
        print("'b' goes back one, 's' skips to the next item, 'q' quits. Every answer is saved as you go.")
    else:
        print("Copy everything on the item's page (Cmd-A, Cmd-C), with its nutrition showing, and paste it here.")
        print("Enter goes to the next item, pasted or not. 'b' goes back one, 'x' deletes the item's paste, 'q' quits.")
        print("'=' says it's the same as an item you've pasted, or a number of them: 3 x Chocolate Chip Cookie.")
        print("Every paste is saved right away.")

    try:
        i = 0
        while i < len(todo):
            print(f"\n({i + 1}/{len(todo)}) {todo[i]}")
            i = max(0, i - 1) if interview(todo[i]) == "back" else i + 1
        while not args.items:
            name = ask("\nAnother item? Its name as on the receipt, with its size (Enter if done): ")
            if name == "":
                break
            name = by_lower.setdefault(name.lower(), name)
            print(name)
            interview(name)
        print("Done.")
    except Quit:
        print("Stopped.")

    done = sum(is_done(item) for item in data)
    partly = f", {len(data) - done} partly" if len(data) > done else ""
    print(f"{done} items done{partly}. They're in {path}")

    # Not after --type, whose numbers it would replace with the pasted ones.
    if data and not args.type and not args.file:
        print("\nReading the pasted text:", flush=True)
        parser_script = Path(__file__).with_name("parse_nutrition.py")
        sys.exit(subprocess.run([sys.executable, parser_script]).returncode)


if __name__ == "__main__":
    main()

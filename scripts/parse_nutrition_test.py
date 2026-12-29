# python3 scripts/parse_nutrition_test.py
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from nutrition_interview import FIELDS, read_same, same_as
from parse_nutrition import parse

DETAILS = (
    "Saturated Fat: 1.5g (7 % DV) 1.5grams (7 Percent Daily Values ) Trans Fat: 0g 0grams "
    "Cholesterol: 0mg (0 % DV) 0milligrams (0 Percent Daily Values ) Dietary Fiber: 3g (10 % DV) 3grams (10 Percent Daily Values ) "
    "Total Sugars: 0g 0grams Added Sugars: 0g (0 % DV) 0grams (0 Percent Daily Values ) "
    "Vitamin D: 2mcg (10 % DV) 2microgram (10 Percent Daily Values ) Calcium: 10mg (0 % DV) 10milligrams (0 Percent Daily Values ) "
    "Iron: 0.5mg (4 % DV) 0.5milligrams (4 Percent Daily Values ) Potassium: 470mg (10 % DV) 470milligrams (10 Percent Daily Values ) "
    "Sodium: 1190mg (8 % DV) 1190milligrams (8 Percent Daily Values )\n*Percent Daily Values (DV) are based on a 2,000 calorie diet\n"
)
SUMMARY = (
    "Calories Calories\n3grams Protein 3g 3grams\nProtein Protein\n"
    "31grams Total Carbs (11 % Daily Value) 31g 31grams\nTotal Carbs (11 % DV ) Total Carbs (11 % Daily Value)\n"
    "11grams Total Fat (14 % Daily Value) 11g 11grams\nTotal Fat (14 % DV ) Total Fat (14 % Daily Value)\n"
)
PAGE = "Nutrition Summary\n230Cal. Calories 230 Cal. 230Cal.\n" + SUMMARY + DETAILS
CALCULATOR = "Nutrition Calculator\n\n230 Cal. Calories 230 Cal. 230 Cal.\n" + SUMMARY + "Caffeine: 0mg 0milligrams " + DETAILS
WANT = dict(zip([k for k, _ in FIELDS], [230, 3, 31, 11, 1.5, 0, 0, 3, 0, 0, 2, 10, 0.5, 470, 1190]))


class ParseTest(unittest.TestCase):
    def test_both_layouts(self):
        self.assertEqual(parse(PAGE), (WANT, []))
        self.assertEqual(parse(CALCULATOR), (WANT, []))

    def test_drinks_leave_out_fiber(self):
        text = PAGE.replace("Dietary Fiber: 3g (10 % DV) 3grams (10 Percent Daily Values ) ", "")
        facts, missing = parse(text)
        self.assertNotIn("fiber_g", facts)
        self.assertEqual(missing, ["fiber_g"])

    def test_errors(self):
        for text, error in [
            (PAGE + CALCULATOR.replace("230 Cal", "240 Cal"), "Calories is given as 230 and 240"),
            (PAGE.replace("1190milligrams", "119milligrams"), "Sodium .* 119 and 1190"),
            (PAGE.replace("Dietary Fiber: 3g", "Dietary Fiber: <1g"), "can't read Dietary Fiber"),
            (PAGE.replace("31g 31grams", "31g"), "can't read Total Carbs"),
            ("something else entirely", "no Calories"),
        ]:
            with self.subTest(error), self.assertRaisesRegex(ValueError, error):
                parse(text)


class SameAsTest(unittest.TestCase):
    DATA = {"Chocolate Chip Cookie": PAGE, "Large Diet Coke®": PAGE, "1 Cookie": "= 1 x Chocolate Chip Cookie"}

    def test_what_can_be_typed(self):
        for typed, saved in [
            ("3 x chocolate chip cookie", "= 3 x Chocolate Chip Cookie"),
            ("3x Chocolate Chip Cookie", "= 3 x Chocolate Chip Cookie"),
            ("Chocolate Chip Cookie", "= 1 x Chocolate Chip Cookie"),
            ("large diet coke", "= 1 x Large Diet Coke®"),
        ]:
            with self.subTest(typed):
                self.assertEqual(read_same(typed, "3 Pack Of Cookies", self.DATA), saved)
        self.assertEqual(same_as("= 3 x Chocolate Chip Cookie"), (3, "Chocolate Chip Cookie"))
        self.assertIsNone(same_as(PAGE))

    def test_what_cannot(self):
        for typed in ["3 x Oatmeal Cookie", "0 x Chocolate Chip Cookie", "3 x 1 Cookie", "3 x"]:
            with self.subTest(typed), self.assertRaises(ValueError):
                read_same(typed, "3 Pack Of Cookies", self.DATA)
        with self.assertRaises(ValueError):
            read_same("Chocolate Chip Cookie", "Chocolate Chip Cookie", self.DATA)

    def run_parser(self, pasted):
        with tempfile.TemporaryDirectory() as folder:
            source, out = Path(folder, "pasted.json"), Path(folder, "out.json")
            source.write_text(json.dumps(pasted), encoding="utf-8")
            script = Path(__file__).with_name("parse_nutrition.py")
            ran = subprocess.run([sys.executable, script, "--pasted", source, "--out", out], capture_output=True, text=True)
            return ran, json.loads(out.read_text(encoding="utf-8")) if out.exists() else None

    def test_numbers_are_multiplied(self):
        # Before the item it's made of, on purpose.
        ran, data = self.run_parser({"3 Pack Of Cookies": "= 3 x Chocolate Chip Cookie", "Chocolate Chip Cookie": PAGE})
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertEqual(data["3 Pack Of Cookies"], {key: n * 3 for key, n in WANT.items()})
        self.assertEqual(data["Chocolate Chip Cookie"], WANT)

    def test_nothing_is_saved_without_the_other_item(self):
        ran, data = self.run_parser({"3 Pack Of Cookies": "= 3 x Chocolate Chip Cookie"})
        self.assertNotEqual(ran.returncode, 0)
        self.assertIn("no pasted page for Chocolate Chip Cookie", ran.stderr)
        self.assertIsNone(data)


if __name__ == "__main__":
    unittest.main()

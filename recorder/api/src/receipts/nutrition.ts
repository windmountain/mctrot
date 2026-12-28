// Nutrition facts for what's on a receipt, from data/mcd-nutrition.json
// (typed or pasted in by hand: scripts/nutrition_interview.py). An item
// that isn't in there has no numbers rather than a guess.
//
// No packages here: the replay's export (recorder/export/) uses it too, and
// has none.
import { readFileSync } from "node:fs";

// What /live uses of each item's facts. The file has more.
const KEYS = ["calories", "protein_g", "carbs_g", "fat_g", "sodium_mg"] as const;
export type Facts = Record<(typeof KEYS)[number], number>;

// Where a receipt calls an item something else: the receipt's name, then
// the file's. ®, ™, capitals and spaces don't matter (see plain).
export const OTHER_NAMES: Record<string, string> = {};

export type Nutrition = (receiptName: string) => Facts | null;

export const NO_NUTRITION: Nutrition = () => null;

// A name without what doesn't matter: "Large Diet Coke®" is "large diet coke".
export function plain(name: string): string {
  return name
    .replace(/[®™©]/g, "")
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function nutrition(file: unknown, otherNames: Record<string, string> = OTHER_NAMES): Nutrition {
  const facts = new Map<string, Facts>();
  const add = (name: string, f: Facts) => {
    for (const key of KEYS) {
      if (!(typeof f?.[key] === "number" && f[key] >= 0)) throw new Error(`nutrition: "${name}" has no ${key}`);
    }
    if (facts.has(plain(name))) throw new Error(`nutrition: more than one "${name}"`);
    facts.set(plain(name), f);
  };
  for (const [name, f] of Object.entries(file as Record<string, Facts>)) add(name, f);
  for (const [receiptName, name] of Object.entries(otherNames)) {
    const f = facts.get(plain(name));
    if (!f) throw new Error(`nutrition: no "${name}", for "${receiptName}"`);
    add(receiptName, f);
  }
  return (name) => facts.get(plain(name)) ?? null;
}

// Throws on a bad file, like loadPlan.
export function loadNutrition(path: string): Nutrition {
  return nutrition(JSON.parse(readFileSync(path, "utf8")));
}

// What was eaten at a McDonald's that's done, from its receipts: null if
// there are none. A receipt never answered counts when only an order made by
// hand was: it's that order's, and came late (see openOrders in ../orders.ts).
type Ordered = { kind: "receipt" | "hand"; storeId: string | null; items: { name: string; qty: number }[]; eaten: boolean | null };
export function itemsEaten(all: Ordered[], storeId: string): Ordered["items"] | null {
  const there = all.filter((o) => o.storeId === storeId);
  const eaten = there.filter((o) => o.eaten);
  const receipts = eaten.some((o) => o.kind === "receipt")
    ? eaten.filter((o) => o.kind === "receipt")
    : eaten.length > 0
      ? there.filter((o) => o.kind === "receipt" && o.eaten === null)
      : [];
  const items = receipts.flatMap((o) => o.items);
  return items.length > 0 ? items : null;
}

export type Nutrients = { calories: number; carbsG: number; fatG: number; proteinG: number; sodiumMg: number };
// nutrition: for all of qty; null when it isn't known.
export type FoodItem = { name: string; qty: number; nutrition: Nutrients | null };

export function foodOf(items: { name: string; qty: number }[], look: Nutrition): FoodItem[] {
  return items.map(({ name, qty }) => {
    const facts = look(name);
    // Rounded, or 3 × 0.1 shows as 0.30000000000000004.
    const times = (n: number) => Math.round(n * qty * 10) / 10;
    return {
      name,
      qty,
      nutrition: facts && {
        calories: times(facts.calories),
        carbsG: times(facts.carbs_g),
        fatG: times(facts.fat_g),
        proteinG: times(facts.protein_g),
        sodiumMg: times(facts.sodium_mg),
      },
    };
  });
}

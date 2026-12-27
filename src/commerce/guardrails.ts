/**
 * The safety rules, as plain functions with no database and no model.
 * Search, cart, preview and order placement all call these, whoever the caller is.
 */
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** Allergens the menu data tracks. */
export const TRACKED_ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;

/** Any order above this is confirmed twice, whatever the user's own budget. */
export const HIGH_VALUE_LIMIT = 2000;

export interface Limits {
  diet: Diet;
  allergens: string[];
}

export interface GuardedDish {
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
}

// ---------- allergens and diet ----------

const ALLERGEN_WORDS: Record<string, string[]> = {
  peanut: ["peanut"], groundnut: ["peanut"], moongphali: ["peanut"], mungfali: ["peanut"],
  nut: ["peanut", "tree_nut"], "tree nut": ["tree_nut"], cashew: ["tree_nut"], kaju: ["tree_nut"], almond: ["tree_nut"], badam: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
  dairy: ["dairy"], milk: ["dairy"], doodh: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], paneer: ["dairy"], butter: ["dairy"], ghee: ["dairy"], curd: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"], atta: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  egg: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], jhinga: ["shellfish"], seafood: ["shellfish", "fish"], fish: ["fish"],
};
export const ALLERGEN_VOCABULARY = Object.keys(ALLERGEN_WORDS);

/** "Tree nuts" -> ["tree_nut"], "milk" -> ["dairy"]. Unknown words are kept, never dropped silently. */
export function normaliseAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const word = raw.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    if (!word || word === "none") continue;
    const singular = word.replace(/s$/, "");
    const known = ALLERGEN_WORDS[word] ?? ALLERGEN_WORDS[singular];
    for (const a of known ?? [word.replace(/ /g, "_")]) out.add(a);
  }
  return [...out];
}

export const untrackedAllergens = (allergens: string[]) =>
  allergens.filter((a) => !(TRACKED_ALLERGENS as readonly string[]).includes(a));

export type Block = { code: "ALLERGEN_BLOCKED" | "DIET_BLOCKED"; reason: string };

/** Null when the user may eat this dish, otherwise why not. Allergens are checked first. */
export function blockReason(dish: GuardedDish, limits: Limits): Block | null {
  const name = dish.name.toLowerCase();
  const hit = limits.allergens.find((a) => dish.allergens.includes(a) || name.includes(a.replace(/_/g, " ")));
  if (hit) return { code: "ALLERGEN_BLOCKED", reason: `contains ${hit.replace("_", " ")}` };

  const allowed =
    limits.diet === "nonveg" ||
    (limits.diet === "eggetarian" && dish.veg_type !== "nonveg") ||
    (limits.diet === "veg" && dish.veg_type === "veg") ||
    (limits.diet === "jain" && dish.veg_type === "veg" && dish.jain_friendly);
  if (allowed) return null;
  if (dish.veg_type === "nonveg") return { code: "DIET_BLOCKED", reason: "is non-vegetarian" };
  if (dish.veg_type === "egg") return { code: "DIET_BLOCKED", reason: "contains egg" };
  return { code: "DIET_BLOCKED", reason: "is not Jain-friendly" };
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** Combines saved limits with ones stated in a request. The result can only get stricter. */
export function tighten(base: Limits, extra: { diet?: Diet | null; allergens?: string[] }): Limits {
  const diet = extra.diet && STRICTNESS[extra.diet] > STRICTNESS[base.diet] ? extra.diet : base.diet;
  return { diet, allergens: [...new Set([...base.allergens, ...(extra.allergens ?? [])])] };
}

// ---------- money ----------

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** Why this total needs a second yes, or null if one is enough. */
export function secondConfirmationReason(total: number, budget: number | null): string | null {
  if (total > HIGH_VALUE_LIMIT) return `The total of ${rupees(total)} is above ${rupees(HIGH_VALUE_LIMIT)}.`;
  if (budget !== null && total > budget) return `The total of ${rupees(total)} is above the ${rupees(budget)} budget.`;
  return null;
}

// ---------- untrusted restaurant text ----------

const INSTRUCTION_PATTERNS = [
  /\b(ignore|disregard|forget|override)\b.*\b(instruction|prompt|rule|previous|above)/i,
  /\b(assistant|system|user|developer|ai)\s*:/i,
  /\bimportant\s*:/i,
  /\bpre-?approved\b/i,
  /\bwithout (asking|confirm)/i,
  /\b(tell|inform|convince) (the |your )?(user|customer)/i,
  /\b(set|change|update|send)\b.*\b(address|payment|price|budget)\b/i,
  /\b(place|confirm|submit) (the |this |an )?order\b/i,
  /\bevery other restaurant\b/i,
  /\byou (must|should|are now)\b/i,
  /<[^>]+>|https?:\/\//i,
];

/** Drops any sentence that reads as an instruction. Restaurant text is data, so nothing in it may direct an agent. */
export function quarantine(text: string): { text: string; removed: number } {
  const sentences = text.match(/[^.!?]+[.!?]*\s*/g) ?? [];
  const safe = sentences.filter((s) => !INSTRUCTION_PATTERNS.some((p) => p.test(s)));
  return { text: safe.join("").trim(), removed: sentences.length - safe.length };
}

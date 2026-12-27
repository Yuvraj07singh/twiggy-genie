/**
 * Turns a message (English or Hinglish) into a small typed request. No model, no I/O.
 * It decides anything safety-related (was that a yes? which allergens were named?) even when a language model is active.
 */
import dishes from "@data/dishes.json";
import { ALLERGEN_VOCABULARY, normaliseAllergens, type Diet } from "@/commerce/guardrails";

export type Relative = "less_spicy" | "more_spicy" | "cheaper" | "faster";
export type Meal = "breakfast" | "lunch" | "dinner" | "snack" | "dessert";

/** What the user wants to eat. Every field is optional: policy.ts decides whether it is enough to act on. */
export interface Wish {
  dish?: string;
  cuisine?: string;
  restaurant?: string; // the name as the user wrote it
  meal?: Meal;
  light?: boolean;
  minSpice?: number;
  maxSpice?: number;
  maxTotal?: number;
  maxEta?: number;
  quantity?: number;
  cheap?: boolean;
  quick?: boolean;
  statedDiet?: Diet;
  statedAllergens?: string[];
}

export type Intent =
  | { kind: "yes" | "no" | "track" | "cancel_order" | "show_cart" | "clear_cart" | "usual" | "greeting" | "thanks" }
  | { kind: "set_quantity"; quantity: number; relative: boolean; target?: string }
  | { kind: "remove"; target?: string }
  | { kind: "swap"; target?: string; wish: Wish; relative?: Relative }
  | { kind: "order"; wish: Wish; addition: boolean };

export interface Understanding {
  intent: Intent;
  /** Limits stated in this message. They only ever tighten what the profile says. */
  diet?: Diet;
  allergens: string[];
  hinglish: boolean;
  /** Phrased as a question rather than a request for food. */
  question: boolean;
}

// ---------- vocabulary ----------

const baseName = (name: string) => name.replace(/\s*\((combo|large|regular|special|coastal)\)/gi, "").trim().toLowerCase();
const NOT_DISH_WORDS = new Set(["veg", "bowl", "special"]);

/** Every word used in a dish name, so new dishes are understood without editing this file. */
const DISH_WORDS = new Set(dishes.flatMap((d) => baseName(d.name).split(/\s+/)).filter((w) => !NOT_DISH_WORDS.has(w)));
const SYNONYMS: Record<string, string> = {
  murgh: "chicken", murga: "chicken", anda: "egg", jhinga: "prawn", shrimp: "prawn", machli: "fish", macchi: "fish", chawal: "rice",
  briyani: "biryani", biriyani: "biryani", noodle: "noodles", panipuri: "pani puri", golgappa: "pani puri", vadapav: "vada pav",
  pavbhaji: "pav bhaji", idly: "idli", dosai: "dosa", chhole: "chole", chola: "chole", schezuan: "schezwan", szechuan: "schezwan", khichadi: "khichdi",
};

const CUISINES: [RegExp, string][] = [
  [/\bsouth indian\b/, "South Indian"], [/\bnorth indian\b|\bpunjabi\b/, "North Indian"],
  [/\bchinese\b|\bindo-?chinese\b/, "Chinese"], [/\bstreet food\b|\bchaat\b|\bchat pata\b|\bchatpata\b/, "Street Food"],
  [/\bsea ?food\b/, "Seafood"], [/\bhealthy\b|\bsalad\b/, "Healthy"],
  [/\bdesserts?\b|\bsweets?\b|\bmeetha\b|\bmithai\b|\bsweet dish\b/, "Desserts"],
];

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, dozen: 12, couple: 2,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
// "do" is Hindi for two, but also English and part of "kar do". It only counts as a number where NUM_DO is used.
const NUM = `\\d{1,3}|${Object.keys(NUMBERS).filter((w) => w.length > 2 || w === "ek").join("|")}`;
const NUM_DO = `${NUM}|do`;
const toNumber = (w: string) => (w === "do" ? 2 : (NUMBERS[w] ?? Number(w)));

const HINGLISH = /\b(kuch|kuchh|chahiye|mangwa|mangao|manga|karo|kardo|kar do|haan|nahi|nahin|mat|bina|teekha|tikha|meetha|khana|bhook|bhookh|andar|wala|wali|mera|mujhe|accha|acha|theek|thik|jaldi|sasta|aur|kahan|hai|hata|badal|bhai|yaar|ke liye)\b/;

const REQUEST = /\b(can|could|will|would) (you|i|we)\b.*\b(get|have|order|find|add|bring|make|send)\b|\b(milega|mangwa|order kar|chahiye)\b/;
const QUESTION = /^(is|are|does|do you|did|what|which|how|why|who|when|kya|kaunsa|kitna)\b|\?$/;

// ---------- yes and no ----------

const YES = /^(?:(?:yes|yeah|yep|yup|y|ok|okay|sure|confirm(?:ed)?|haa?n?|ji|bilkul|pakka|done|great|perfect|theek hai|thik hai|sahi hai|kar ?do|mangwa ?do|manga ?do|order kar ?do|go ahead|go for it|do it|sounds good|looks good|place (?:the |my |this )?order|place it|order it|order this|add it|add that|that works|i agree|i(?:'m| am) sure|please|pls|bhai|yaar|now|it|the order)\b[\s,.!]*)+$/;
const YES_FILLER = /^(?:(?:please|pls|bhai|yaar|now|it|the order|ji)\b[\s,.!]*)+$/;
const NO = /^(?:no|nope|nah|nahi|nahin|na|mat karo|don'?t|do not|cancel|cancel it|stop|not now|leave it|rehne do|never ?mind)\b(?!.*\b(peanut|dairy|nut|egg|soy|gluten|onion|spicy|spice)\b)[^,]{0,30}$/;

/** Strict on purpose: "yes but make it two" is an edit, not a yes. */
export function isYes(text: string) {
  const t = text.trim().toLowerCase();
  return YES.test(t) && !YES_FILLER.test(t);
}

// ---------- parts of a request ----------

function takeAllergens(text: string): { allergens: string[]; diet?: Diet; rest: string } {
  const words = ALLERGEN_VOCABULARY.slice().sort((a, b) => b.length - a.length).join("|");
  const item = `(?:any |the |added )?(?:${words})(?:e?s)?`;
  const list = `${item}(?:(?:\\s*,\\s*|\\s+(?:or|and|aur|ya)\\s+|\\s*&\\s*)(?:no )?${item})*`;
  const found: string[] = [];
  let rest = text;
  let diet: Diet | undefined;
  const collect = (m: string) => {
    found.push(...(m.match(new RegExp(`\\b(?:${words})(?:e?s)?\\b`, "g")) ?? []));
    return " ";
  };
  rest = rest.replace(/\b(no|without|bina)\s+(onions?|pyaa?z)(\s*(,|and|or|aur|ya)?\s*(no\s+)?(garlic|lehsun|lahsun))?\b|\bno garlic\b/g, () => {
    diet = "jain"; // no onion or garlic is what a Jain-friendly dish guarantees in this dataset
    return " ";
  });
  for (const p of [
    `\\b(?:no|without|avoid|bina|except|minus|zero)\\s+${list}`,
    `\\ballerg(?:ic|y)\\s+(?:to|from|hai)?\\s*${list}`,
    `\\b${list}\\s*(?:-| )?(?:free\\b|allerg(?:y|ic)\\b|se allergy\\b|nahi\\b|mat\\b)`,
    `\\bcan(?:'t|not) (?:eat|have)\\s+${list}`,
  ]) rest = rest.replace(new RegExp(p, "g"), collect);
  return { allergens: normaliseAllergens(found), diet, rest };
}

function findDiet(t: string): Diet | undefined {
  if (/\bjain\b/.test(t)) return "jain";
  if (/\bnon[- ]?veg/.test(t)) return undefined;
  if (/\begg(e|i)tarian\b/.test(t)) return "eggetarian";
  if (/\bvegan\b|\bveg\b|\bvegetarian\b|\bshakahari\b/.test(t)) return "veg";
  return undefined;
}

function dishWords(text: string): string | undefined {
  const out: string[] = [];
  for (const raw of text.replace(/[^a-z\s]/g, " ").split(/\s+/)) {
    const single = raw.length > 3 ? raw.replace(/s$/, "") : raw;
    const word = SYNONYMS[raw] ?? SYNONYMS[single] ?? (DISH_WORDS.has(raw) ? raw : DISH_WORDS.has(single) ? single : null);
    if (word) out.push(...word.split(" "));
  }
  return out.length ? [...new Set(out)].join(" ") : undefined;
}

const RESTAURANT_WORDS = /\b(hub|express|point|corner|junction|house|cafe|darbar|kitchen|co|restaurant)\b/;

/** "order from Spice House 7, whatever" -> "spice house 7". Whether it exists is checked later against the city. */
function takeRestaurant(text: string): { name?: string; rest: string } {
  const from = text.match(/\b(?:from|at)\s+((?:the\s+)?[a-z][a-z' ]*?(?:\s\d{1,3})?)(?=\s*(?:[,.!?]|$|\bunder\b|\bfor\b|\bwith\b|\bin\b|\bwithout\b|\bwhatever\b|\bplease\b))/);
  const name = from?.[1]?.replace(/^the /, "").trim();
  if (from && name && !/^(home|office|here|there|scratch|menu|cart|anywhere|somewhere|a|an|any)\b/.test(name)) {
    return { name, rest: text.replace(from[0], " ") };
  }
  const bare = text.match(/\b[a-z]+ (?:hub|express|point|corner|junction|house|cafe|darbar|kitchen|co) \d{1,3}\b/);
  return bare ? { name: bare[0], rest: text.replace(bare[0], " ") } : { rest: text };
}

function parseWish(input: string): Wish {
  const wish: Wish = {};
  const place = takeRestaurant(input);
  if (place.name && (RESTAURANT_WORDS.test(place.name) || !dishWords(place.name))) wish.restaurant = place.name;
  let t = wish.restaurant ? place.rest : input;

  // Numbers are consumed in order: time, then money, and only what is left can be a quantity.
  t = t.replace(/\b(\d{1,3})\s*-?\s*(?:min(?:ute)?s?|mnt)\b(?:\s*(?:mein|me|or less|ke andar))?/g, (_, n) => ((wish.maxEta = Number(n)), " "));
  t = t.replace(/\b(?:under|below|less than|within|max(?:imum)?|up ?to|not more than|budget(?: of| is)?|around)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?:\s*(?:rupees|rs|bucks))?/g, (_, n) => ((wish.maxTotal = Number(n)), " "));
  t = t.replace(/(?:₹|\brs\.?)\s*(\d{2,6})\b(?:\s*(?:ke andar|se kam|tak|or less|max))?|\b(\d{2,6})\s*(?:(?:rupees|rs|rupaye|rupay|bucks)(?:\s*(?:ke andar|se kam|tak|or less|max))?|ke andar|se kam|tak|or less|max)\b/g, (_, a, b) => ((wish.maxTotal = Number(a ?? b)), " "));

  const size = "(?:x |plates? (?:of )?|portions? (?:of )?|servings? (?:of )?|large |regular |special |veg |more |of )*";
  const qty =
    t.match(new RegExp(`\\bfor (${NUM})\\b`)) ?? t.match(new RegExp(`\\b(${NUM}) (?:logon|log|people|persons?) ke liye\\b`)) ??
    t.match(/\bx ?(\d{1,2})\b/) ??
    t.match(new RegExp(`\\b(${NUM_DO}) ${size}(?:${[...DISH_WORDS, ...Object.keys(SYNONYMS)].join("|")})s?\\b`)) ??
    t.match(new RegExp(`\\b(${NUM_DO}) (?:plates?|portions?|servings?)\\b`));
  if (qty) wish.quantity = toNumber(qty[1]!);

  if (/\b(less|not too|not very|not so|no|kam) (spicy|teekha|tikha|spice)\b|\bmild\b|\bnon-? ?spicy\b/.test(t)) wish.maxSpice = 1;
  else if (/\bspicy\b|\bteekha\b|\btikha\b|\bmasaledar\b|\bfiery\b|\bextra hot\b/.test(t)) wish.minSpice = 3;
  if (/\blight\b|\bhalka\b|\bhealthy\b/.test(t)) wish.light = true;
  if (/\bcheap(est)?\b|\bsasta\b|\bsaste\b/.test(t)) wish.cheap = true;
  if (/\bquick(ly)?\b|\bfast\b|\bjaldi\b|\basap\b/.test(t)) wish.quick = true; // a preference, not a limit: as a hard cut-off it refused dishes people wanted

  if (/\bbreakfast\b|\bnashta\b/.test(t)) wish.meal = "breakfast";
  else if (/\blunch\b/.test(t)) wish.meal = "lunch";
  else if (/\bdinner\b|\braat ka khana\b/.test(t)) wish.meal = "dinner";
  else if (/\bsnacks?\b/.test(t)) wish.meal = "snack";

  for (const [pattern, cuisine] of CUISINES) {
    if (!pattern.test(t)) continue;
    wish.cuisine = cuisine;
    t = t.replace(pattern, " ");
    break;
  }
  if (wish.cuisine === "Desserts") wish.meal = "dessert";
  if (wish.cuisine === "Healthy") wish.light = true;
  wish.dish = dishWords(t);
  // "sprouts chaat" and "paneer salad" name dishes, so the cuisine guess would only get in the way.
  if (wish.dish && (wish.cuisine === "Street Food" || wish.cuisine === "Healthy")) {
    if (wish.cuisine === "Healthy" && /\bsalad\b/.test(input)) wish.dish += " salad";
    delete wish.cuisine;
  }
  return wish;
}

function relativeIn(t: string): Relative | undefined {
  if (/\b(less|not so|not as|kam) (spicy|teekha|tikha|hot)\b|\bmilder\b/.test(t)) return "less_spicy";
  if (/\b(more|zyada|jyada|extra) (spicy|teekha|tikha|hot)\b|\bspicier\b/.test(t)) return "more_spicy";
  if (/\bcheaper\b|\bless expensive\b|\b(aur )?sasta\b/.test(t)) return "cheaper";
  if (/\bfaster\b|\bquicker\b/.test(t)) return "faster";
  return undefined;
}

// ---------- the whole message ----------

export function understand(message: string): Understanding {
  const text = message.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
  const limits = takeAllergens(text);
  const diet = limits.diet ?? findDiet(text);
  const allergens = [...limits.allergens];
  if (/\bvegan\b/.test(text)) allergens.push("dairy", "egg");
  return { intent: intentOf(text, limits.rest, diet, allergens), diet, allergens, hinglish: HINGLISH.test(text), question: QUESTION.test(text) && !REQUEST.test(text) };
}

function intentOf(text: string, rest: string, diet: Diet | undefined, allergens: string[]): Intent {
  const t = rest.replace(/\s+/g, " ").trim();
  if (isYes(text)) return { kind: "yes" };
  if (/\bcancel\b.*\border\b|\border\b.*\bcancel\b/.test(text)) return { kind: "cancel_order" };
  if (NO.test(text)) return { kind: "no" };
  if (/\btrack\b|\bwhere(?:'s| is)\b.*\b(order|food)\b|\border status\b|\bstatus\b|\b(order|khana) (kahan|kaha)\b|\bkab (tak )?aayega\b/.test(t)) return { kind: "track" };
  if (/\b(clear|empty|reset)\b.*\bcart\b|\bstart over\b|\bcart khali\b/.test(t)) return { kind: "clear_cart" };
  if (/\b(show|view|see|what'?s in|check)\b.*\bcart\b|^(my )?cart$/.test(t)) return { kind: "show_cart" };
  if (/\b(my|the) usual\b|\busual\b|\bsame as (last|before)\b|\breorder\b|\border again\b|\bwahi wala\b|\bhamesha wala\b/.test(t)) return { kind: "usual" };
  if (/^(hi|hello|hey|namaste|hola|yo|good (morning|afternoon|evening))\b[\s!.]*(genie)?[\s!.]*$/.test(t)) return { kind: "greeting" };
  if (/^(thanks|thank you|thx|shukriya|dhanyavaad)\b/.test(t)) return { kind: "thanks" };

  // Edits to the cart
  const relative = relativeIn(t);
  const swap =
    t.match(/\b(?:swap|replace|change|switch|exchange)\s+(?:the |my |out )?(.*?)\s+(?:for|with|to|by)\s+(.+)/) ??
    t.match(/^(.*?)\s+(?:ki|ke|ka) (?:jagah|badle)\s+(.+)/);
  if (swap && !new RegExp(`^(${NUM_DO})( plates?)?$`).test(swap[2]!.trim())) {
    return { kind: "swap", target: dishWords(swap[1]!), wish: parseWish(swap[2]!), relative };
  }
  const instead = t.match(/^(.*?)\s*\binstead of\s+(.+)$/);
  if (instead) return { kind: "swap", target: dishWords(instead[2]!), wish: parseWish(instead[1]!), relative };
  if (/\b(remove|delete|drop|take out|hata do|hatao|nikal do)\b/.test(t)) return { kind: "remove", target: dishWords(t) };
  if (relative || /\b(something else|anything else|another option|kuch aur|different)\b|\binstead\b/.test(t)) {
    return { kind: "swap", wish: parseWish(t), relative };
  }

  const more = t.match(new RegExp(`\\b(${NUM}|do) (?:more|aur)\\b|\\badd (${NUM}) more\\b`));
  if (more) return { kind: "set_quantity", quantity: toNumber((more[1] ?? more[2])!), relative: true, target: dishWords(t) };
  const set =
    t.match(new RegExp(`\\b(?:make|change|set|update|keep)\\b(?: (?:it|that|this|the|them|quantity|to|of|[a-z]+)){0,6}? (${NUM_DO})\\b(?! ?(?:min|rs|rupees))`)) ??
    t.match(new RegExp(`^(?:isko |ise |usko |iska )?(${NUM_DO})(?: plates?)? (?:kar ?do|karo|kar dena|chahiye)$`)) ??
    t.match(new RegExp(`^(?:just )?(${NUM})(?: of (?:them|those|it)| please)?$`));
  if (set) return { kind: "set_quantity", quantity: toNumber(set[1]!), relative: false, target: dishWords(t) };
  if (/\bdouble (it|that)\b/.test(t)) return { kind: "set_quantity", quantity: 2, relative: false };

  const wish = parseWish(t);
  if (diet) wish.statedDiet = diet;
  if (allergens.length) wish.statedAllergens = allergens;
  return { kind: "order", wish, addition: /\b(also|add|too|as well|along with|saath|aur ek|plus)\b/.test(t) };
}

export { baseName };

/**
 * Turns a message (English, Hinglish or Hindi) into a small typed request. No model, no I/O.
 * It decides anything safety-related (was that a yes? which allergens were named?) even when a language model is active.
 */
import { ALLERGEN_VOCABULARY, normaliseAllergens, type Diet } from "@/commerce/guardrails";
import { AREAS, type City } from "@/commerce/places";
import { clean, findDishes, notSold, unknownWords } from "./lexicon";

export type Relative = "less_spicy" | "more_spicy" | "cheaper" | "faster";
export type Meal = "breakfast" | "lunch" | "dinner" | "snack" | "dessert";

/** What the user wants to eat. Every field is optional: policy.ts decides whether it is enough to act on. */
export interface Wish {
  dish?: string;
  /** Set when two or more dishes were named. */
  items?: { dish: string; quantity: number; veg?: boolean }[];
  /** "2 veg and 1 non-veg" */
  group?: { veg: number; nonveg: number };
  /** A mixed group whose split we weren't told. */
  mixed?: boolean;
  exclude?: string[];
  /** A food nobody in the catalogue makes. */
  unsold?: string;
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

export type Topic = "compare" | "rating" | "allergens" | "spice" | "ingredients" | "why" | "price" | "time";
export type Intent =
  | { kind: "yes" | "no" | "track" | "cancel_order" | "show_cart" | "clear_cart" | "usual" | "greeting" | "thanks" | "undo" }
  | { kind: "chat"; topic: "help" | "joke" | "who" | "mood" | "kitchen_note" }
  | { kind: "ask"; topic: Topic; dish?: string; dishes?: string[]; allergens: string[] }
  | { kind: "places"; sort: "rating" | "eta" | "best"; cuisine?: string }
  | { kind: "menu"; restaurant?: string }
  | { kind: "move"; to: { city: City; area: string } | null; rest: string }
  | { kind: "set_quantity"; quantity: number; relative: boolean; target?: string }
  | { kind: "remove"; target?: string }
  | { kind: "swap"; target?: string; wish: Wish; relative?: Relative }
  | { kind: "order"; wish: Wish; addition: boolean };

export interface Understanding {
  intent: Intent;
  /** A diet the user claimed as their own ("I'm vegetarian"). It lasts for the chat and only ever tightens the profile. */
  diet?: Diet;
  allergens: string[];
  /** "I'm not allergic to dairy". Can undo what was said in chat, never what is on the profile. */
  retracted: string[];
  hinglish: boolean;
  /** Phrased as a question rather than a request for food. */
  question: boolean;
  /** The message talks about the person: "I'm allergic to", "we are". */
  personal: boolean;
  /** Content words that matched nothing. Not empty means part of the message was missed. */
  unknown: string[];
}

// ---------- vocabulary ----------

const CUISINES: [RegExp, string][] = [
  [/\bsouth indian\b/, "South Indian"], [/\bnorth indian\b|\bpunjabi\b/, "North Indian"],
  [/\bchinese\b|\bindo-?chinese\b/, "Chinese"], [/\bstreet food\b|\bchaat\b|\bchat pata\b|\bchatpata\b/, "Street Food"],
  [/\bsea ?food\b/, "Seafood"], [/\bhealthy\b|\bsalad\b/, "Healthy"],
  [/\bdesserts?\b|\bsweets?\b(?! \w+ \d)|\bmeetha\b|\bmithai\b|\bsweet dish\b/, "Desserts"],
];

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, dozen: 12, couple: 2,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
};
// "do" is Hindi for two, but also English and part of "kar do". It only counts as a number where NUM_DO is used.
const NUM = `\\d{1,3}|${Object.keys(NUMBERS).filter((w) => w.length > 2 || w === "ek").join("|")}`;
const NUM_DO = `${NUM}|do`;
const toNumber = (w: string) => (w === "do" ? 2 : (NUMBERS[w] ?? Number(w)));

const HINGLISH = /\b(kuch|kuchh|chahiye|mangwa|mangao|manga|karo|kardo|kar do|haan|nahi|nahin|mat|bina|teekha|meetha|khana|bhook|bhookh|andar|wala|wali|mera|mujhe|accha|acha|theek|thik|jaldi|sasta|aur|kahan|hai|hata|badal|bhai|yaar|ke liye)\b/;

const REQUEST = /\b(can|could|will|would) (you|i|we)\b.*\b(get|have|order|find|add|bring|make|send)\b|\b(milega|mangwa|order kar|chahiye)\b/;
const QUESTION = /^(is|are|does|do you|did|what|which|how|why|who|when|kya|kaunsa|kitna)\b|\?$/;

// ---------- yes and no ----------

const YES = /^(?:(?:yes|yeah|yep|yup|y|ok|okay|sure|confirm(?:ed)?|haa?n?|ji|bilkul|pakka|done|great|perfect|theek hai|thik hai|sahi hai|kar ?do|mangwa ?do|manga ?do|order kar ?do|go ahead|go for it|do it|sounds good|looks good|place (?:the |my |this )?order|place it|order it|order this|add it|add that|that works|i agree|i(?:'m| am) sure|please|pls|bhai|yaar|now|it|the order)\b[\s,.!]*)+$/;
const YES_FILLER = /^(?:(?:please|pls|bhai|yaar|now|it|the order|ji)\b[\s,.!]*)+$/;
const NO = /^(?:no|nope|nah|nahi|nahin|na|mat karo|don'?t|do not|cancel|cancel it|stop|not now|leave it|rehne do|never ?mind)\b(?!.*\b(peanut|dairy|nut|egg|soy|gluten|onion|spicy|spice)\b)[^,]{0,30}$/;

/** Strict on purpose: "yes but make it two" is an edit, not a yes. */
export function isYes(text: string) {
  const t = clean(text);
  return YES.test(t) && !YES_FILLER.test(t);
}

// ---------- parts of a message, each removed from the text once read ----------

function takeAllergens(text: string) {
  // "no paneer" is a taste, handled as an excluded dish. "allergic to paneer" is dairy.
  const words = ALLERGEN_VOCABULARY.filter((w) => w !== "paneer" || /allerg/.test(text)).sort((a, b) => b.length - a.length).join("|");
  const item = `(?:any |the |added )?(?:${words})(?:e?s)?`;
  const list = `${item}(?:(?:\\s*,\\s*|\\s+(?:or|and|aur|ya)\\s+|\\s*&\\s*)(?:no )?${item})*`;
  const pick = (m: string, into: string[]) => {
    into.push(...(m.match(new RegExp(`\\b(?:${words})(?:e?s)?\\b`, "g")) ?? []));
    return " ";
  };
  const stated: string[] = [];
  const retracted: string[] = [];
  let diet: Diet | undefined;
  let rest = text.replace(new RegExp(`\\b(?:not|no longer|never|isn't|aren't) (?:actually |really )?allergic to ${list}`, "g"), (m) => pick(m, retracted));
  rest = rest.replace(/\b(no|without|bina)\s+(onions?|pyaa?z)(\s*(,|and|or|aur|ya)?\s*(no\s+)?(garlic|lehsun|lahsun))?\b|\bno garlic\b/g, () => {
    diet = "jain"; // no onion or garlic is what a Jain-friendly dish guarantees in this dataset
    return " ";
  });
  for (const p of [
    `\\b(?:no|without|avoid|bina|except|minus|zero)\\s+${list}`,
    `\\ballerg(?:ic|y)\\s+(?:to|from|hai)?\\s*${list}`,
    `\\b${list}\\s*(?:-| )?(?:free\\b|allerg(?:y|ic)\\b|se allergy\\b|nahi\\b|mat\\b)`,
    `\\bcan(?:'t|not) (?:eat|have)\\s+${list}`,
  ]) rest = rest.replace(new RegExp(p, "g"), (m) => pick(m, stated));
  return { stated: normaliseAllergens(stated), retracted: normaliseAllergens(retracted), diet, rest };
}

function findDiet(t: string): Diet | undefined {
  if (/\bnon[- ]?veg/.test(t)) return undefined;
  if (/\bjain\b/.test(t)) return "jain";
  if (/\begg(e|i)tarian\b/.test(t)) return "eggetarian";
  if (/\bvegan\b|\bveg\b|\bvegetarian\b|\bshakahari\b/.test(t)) return "veg";
  return undefined;
}

const dishIn = (text: string) => findDishes(text).map((m) => m.dish).join(" ") || undefined;

/** "chicken but not biryani", "anything except dosa" */
function takeExclusions(text: string): { exclude: string[]; rest: string } {
  const exclude: string[] = [];
  const rest = text.replace(/\b(?:except|but not|not|anything but|other than|apart from|besides|no|without|bina)\s+(?:a |an |the |any )?([a-z ]+)/g, (whole, tail: string) => {
    const [first] = findDishes(tail);
    if (!first || first.start > 0) return whole;
    exclude.push(first.dish);
    return ` ${tail.slice(first.end)}`;
  });
  return { exclude, rest };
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

const PLACES = (Object.keys(AREAS) as City[]).flatMap((city) => Object.keys(AREAS[city]).map((area) => ({ city, area })));

/** "deliver it to Koramangala instead". Null means an address change to somewhere we don't know. */
function takeMove(text: string): { to: { city: City; area: string } | null; rest: string } | undefined {
  const known = PLACES.find((p) => text.includes(p.area.toLowerCase()));
  if (known) {
    const phrase = new RegExp(`(?:\\b(?:and |please )?(?:deliver|send|bring|ship)(?: (?:it|this|that|them|my order|the order))?)?(?:\\bchange (?:my |the )?(?:delivery )?(?:address|location|area))?(?:\\bi(?:'m| am)(?: now)?)?\\s*\\b(?:to|in|at|near)?\\s*${known.area.toLowerCase()}\\b(?: instead| please| now)?`);
    return { to: known, rest: text.replace(phrase, " ").trim() };
  }
  if (/\b(change|update|wrong|different|new)\b.*\b(address|location)\b|\b(deliver|send) (it |this |that |the order )?(to|at) (?!me\b|us\b|my (home|house|place)\b)/.test(text)) return { to: null, rest: "" };
  return undefined;
}

const SIZE = "(?:x |plates? (?:of )?|portions? (?:of )?|servings? (?:of )?|large |regular |special |veg |more |of |some )*";

function parseWish(input: string): Wish {
  const wish: Wish = {};
  const place = takeRestaurant(input);
  if (place.name && (RESTAURANT_WORDS.test(place.name) || !dishIn(place.name))) wish.restaurant = place.name;
  const excluded = takeExclusions(wish.restaurant ? place.rest : input);
  if (excluded.exclude.length) wish.exclude = excluded.exclude;
  let t = excluded.rest;

  // Numbers are consumed in order: time, then money, and only what is left can be a quantity.
  t = t.replace(/\b(\d{1,3})\s*-?\s*(?:min(?:ute)?s?|mnt)\b(?:\s*(?:mein|me|or less|ke andar))?/g, (_, n) => ((wish.maxEta = Number(n)), " "));
  t = t.replace(/\b(?:under|below|less than|within|max(?:imum)?|up ?to|not more than|budget(?: of| is)?(?: only| just)?|around)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?:\s*(?:rupees|rs|bucks))?/g, (_, n) => ((wish.maxTotal = Number(n)), " "));
  t = t.replace(/(?:₹|\brs\.?)\s*(\d{2,6})\b(?:\s*(?:ke andar|se kam|tak|or less|max))?|\b(\d{2,6})\s*(?:(?:rupees|rs|rupaye|rupay|bucks)(?:\s*(?:ke andar|se kam|tak|or less|max))?|ke andar|se kam|tak|or less|max)\b/g, (_, a, b) => ((wish.maxTotal = Number(a ?? b)), " "));

  const mentions = findDishes(t);
  const before = (at: number) => t.slice(0, at).match(new RegExp(`(?:^|[^a-z0-9])(${NUM_DO}|an?) ${SIZE}$`))?.[1];
  const people = new RegExp(`\\b(${NUM})\\s*(?:are |is |of us (?:are )?)?(?:pure )?(non[- ]?)?veg\\w*`, "g");
  const group = { veg: 0, nonveg: 0 };
  for (const m of mentions.length ? [] : t.matchAll(people)) group[m[2] ? "nonveg" : "veg"] += toNumber(m[1]!);
  if (group.veg && group.nonveg) wish.group = group;
  else if (/\bveg\b.*\b(?:and|or|aur)\b.*\bnon[- ]?veg|\bnon[- ]?veg.*\b(?:and|or|aur)\b.*\bveg\b/.test(t)) wish.mixed = true;

  if (mentions.length > 1) {
    wish.items = mentions.map((m) => ({ dish: m.dish, quantity: toNumber(before(m.start) ?? "1"), ...(/\bveg $/.test(t.slice(0, m.start)) && { veg: true }) }));
  } else {
    const near = mentions[0] && before(mentions[0].start);
    const qty = (/\bme and my (?!friends\b|family\b)\w+|\b(?:both|two) of us\b/.test(t) ? "two" : undefined) ?? t.match(new RegExp(`\\bfor (${NUM})\\b`))?.[1] ?? t.match(new RegExp(`\\b(${NUM}) (?:logon|log|people|persons?) ke liye\\b`))?.[1] ??
      t.match(/\bx ?(\d{1,2})\b/)?.[1] ?? (near && !/^an?$/.test(near) ? near : undefined) ?? t.match(new RegExp(`\\b(${NUM_DO}) (?:plates?|portions?|servings?)\\b`))?.[1];
    if (qty) wish.quantity = toNumber(qty);
  }

  if (/\b(less|not too|not very|not so|no|kam) (spicy|teekha|spice)\b|\bmild\b|\bnon-? ?spicy\b/.test(t)) wish.maxSpice = 1;
  else if (/\bspicy\b|\bteekha\b|\bmasaledar\b|\bfiery\b|\bextra hot\b/.test(t)) wish.minSpice = 3;
  if (/\blight\b|\bhalka\b|\bhealthy\b/.test(t)) wish.light = true;
  if (/\bcheap(est)?\b|\bsasta\b|\bsaste\b/.test(t)) wish.cheap = true;
  if (/\bquick(ly)?\b|\bfast(est)?\b|\bjaldi\b|\basap\b/.test(t)) wish.quick = true; // a preference, not a limit: as a hard cut-off it refused dishes people wanted

  if (/\bbreakfast\b|\bnashta\b/.test(t)) wish.meal = "breakfast";
  else if (/\blunch\b/.test(t)) wish.meal = "lunch";
  else if (/\bdinner\b|\bmeal\b|\braat ka khana\b/.test(t)) wish.meal = "dinner";
  else if (/\bsnacks?\b/.test(t)) wish.meal = "snack";

  wish.cuisine = CUISINES.find(([p]) => p.test(t))?.[1];
  if (wish.cuisine === "Desserts") wish.meal = "dessert";
  if (wish.cuisine === "Healthy") wish.light = true;
  if (mentions.length === 1) wish.dish = mentions[0]!.dish;
  // "sprouts chaat" and "paneer salad" name dishes, so the cuisine guess would only get in the way.
  if (mentions.length && wish.cuisine !== "Chinese" && wish.cuisine !== "Desserts") delete wish.cuisine;
  if (!wish.cuisine) delete wish.cuisine;
  const unsold = notSold(t);
  if (unsold) wish.unsold = unsold;
  return wish;
}

function relativeIn(t: string): Relative | undefined {
  if (/\b(less|not so|not as|kam) (spicy|teekha|hot)\b|\bmilder\b/.test(t)) return "less_spicy";
  if (/\b(more|zyada|jyada|extra) (spicy|teekha|hot)\b|\bspicier\b/.test(t)) return "more_spicy";
  if (/\bcheaper\b|\bless expensive\b|\b(aur )?sasta\b/.test(t)) return "cheaper";
  if (/\bfaster\b|\bquicker\b/.test(t)) return "faster";
  return undefined;
}

// ---------- the whole message ----------

export function understand(message: string): Understanding {
  const text = clean(message);
  const limits = takeAllergens(text);
  const question = QUESTION.test(text) && !REQUEST.test(text);
  const allergens = [...limits.stated];
  if (/\bvegan\b/.test(text)) allergens.push("dairy", "egg");
  const diet = limits.diet ?? findDiet(text);
  const intent = intentOf(text, limits.rest, { diet, allergens, question });
  // Asking whether a dosa is gluten free doesn't mean the user avoids gluten.
  const asking = intent.kind === "ask" || intent.kind === "menu" || intent.kind === "places";
  // "3 veg biryani" describes a dish. "I'm vegetarian" describes the person, and lasts.
  const personal = /\b(i am|i'm|im|we are|we're|i only eat|i don't eat (?:meat|egg|chicken)|main|hum|allergic|allergy)\b/.test(text);
  return {
    intent, diet: personal && !asking ? diet : undefined, allergens: asking ? [] : allergens, retracted: limits.retracted, personal, hinglish: HINGLISH.test(text), question,
    unknown: intent.kind === "order" ? unknownWords(limits.rest) : [],
  };
}

function questionAbout(text: string, rest: string, allergens: string[], question: boolean): Intent | undefined {
  const mentions = findDishes(rest);
  const dish = mentions.map((m) => m.dish).join(" ") || undefined;
  if (!allergens.length && question) {
    // "does butter chicken have dairy in it?": read allergens from what is left once the dish itself is set aside
    const others = mentions.reduceRight((s, m) => s.slice(0, m.start) + s.slice(m.end), rest);
    allergens = normaliseAllergens(others.match(new RegExp(`\\b(?:${ALLERGEN_VOCABULARY.join("|")})(?=s?\\b)`, "g")) ?? []);
  }
  if (mentions.length > 1 && (/\b(cheaper|cheapest|pricier|costs? (?:less|more)|compare|vs|versus|faster|quicker|spicier|milder|better)\b/.test(text) && (question || /\b(which|compare|vs|versus)\b/.test(text)))) {
    return { kind: "ask", topic: "compare", dishes: mentions.map((m) => m.dish), allergens };
  }
  if (/\bratings?\b|\brated\b/.test(text) && /\b(this|that|it|its|the|their)\b/.test(text) && !/\b(best|top|highest)\b/.test(text)) return { kind: "ask", topic: "rating", dish, allergens };
  if (/^why\b|\bwhy (did|this|that|not)\b/.test(text)) return { kind: "ask", topic: "why", allergens };
  if (/\bingredients?\b|\bmade (of|from|with)\b|\bwhat(?:'s| is) in (it|this|that|the)\b(?!.*\bcart\b)/.test(text)) return { kind: "ask", topic: "ingredients", dish, allergens };
  if (question && allergens.length && !/allerg/.test(text) && (dish || /\b(it|this|that)\b/.test(text))) return { kind: "ask", topic: "allergens", dish, allergens };
  if (question && /\b(spicy|teekha|hot|mild)\b/.test(text) && (dish || /\b(it|this|that)\b/.test(text)) && !/\b(what|which|any|something)\b/.test(text)) return { kind: "ask", topic: "spice", dish, allergens };
  if (/\bhow much\b|\bwhat(?:'s| is) the (price|cost|total)\b|\bkitne ka\b/.test(text)) return { kind: "ask", topic: "price", dish, allergens };
  if (/\bhow long\b|\bwhat time\b|\bkitni der\b/.test(text)) return { kind: "ask", topic: "time", dish, allergens };
  return undefined;
}

function intentOf(text: string, rest: string, seen: { diet?: Diet; allergens: string[]; question: boolean }): Intent {
  const t = rest.replace(/\s+/g, " ").trim();
  if (isYes(text)) return { kind: "yes" };
  if (/\bcancel\b.*\border\b|\border\b.*\bcancel\b/.test(text)) return { kind: "cancel_order" };

  // "actually two", "no, 3", "ek nahi do chahiye"
  const bare =
    t.match(new RegExp(`^(?:(?:actually|no|nah|sorry|wait|i mean|just|only|make it|i want|i need|isko|ise|usko|iska)[, ]+)*(${NUM})(?: plates?)?(?: of (?:them|those|it))?(?: please| only| kar ?do| karo| kar dena| chahiye)*$`)) ??
    t.match(/^(?:(?:isko|ise|usko|iska) )?(do)(?: plates?)? (?:kar ?do|karo|kar dena|chahiye)$/) ?? t.match(new RegExp(`\\b(?:${NUM}) nahi (${NUM_DO})\\b`));
  if (bare) return { kind: "set_quantity", quantity: toNumber(bare[1]!), relative: false };

  if (NO.test(text)) return { kind: "no" };
  if (/\btrack\b|\bwhere(?:'s| is)\b.*\b(order|food)\b|\border status\b|\bstatus\b|\b(order|khana) (kahan|kaha)\b|\bkab (tak )?aayega\b|^(has|have|is|did|are)\b.*\b(accepted|delivered|ready|left|on (its|the) way|reached|arrived|arriving)\b/.test(t)) return { kind: "track" };
  if (/\b(clear|empty|reset)\b.*\bcart\b|\bstart over\b|\bcart khali\b/.test(t)) return { kind: "clear_cart" };
  if (/\b(show|view|see|what'?s in|check)\b.*\bcart\b|^(my )?cart$/.test(t)) return { kind: "show_cart" };
  if (/\b(my|the) usual\b|\busual\b|\bsame as (last|before)\b|\bsame (thing |order |one )?again\b|\breorder\b|\border again\b|\bwahi wala\b|\bhamesha wala\b/.test(t)) return { kind: "usual" };
  if (/^(hi|hello|hey|namaste|hola|yo|good (morning|afternoon|evening))\b[\s!.]*(genie)?[\s!.]*$/.test(t)) return { kind: "greeting" };
  if (/^(thanks|thank you|thx|shukriya|dhanyavaad)\b/.test(t)) return { kind: "thanks" };

  // Talk that isn't about ordering
  if (/\bwhat (can|do) you do\b|^help\b|\bhow (do|does) (this|it|you) work\b|\bwhat are you\b/.test(t)) return { kind: "chat", topic: "help" };
  if (/\bwho (made|built|created|are) you\b|\bare you (an? )?(ai|bot|human|robot|real)\b/.test(t)) return { kind: "chat", topic: "who" };
  if (/\bjoke\b/.test(t)) return { kind: "chat", topic: "joke" };
  if (/^(how are you|how's it going|what's up|kaise ho|kya haal)\b/.test(t)) return { kind: "chat", topic: "mood" };

  if (/\b(oily|less oil|no oil|less salt|no salt|crispy|extra (?:cheese|butter|gravy|sauce|chutney|raita)|well done|cutlery|napkins?|note (?:to|for) the)\b/.test(t)) return { kind: "chat", topic: "kitchen_note" };

  const move = takeMove(t);
  if (move) return { kind: "move", ...move };
  const asked = questionAbout(text, t, seen.allergens, seen.question);
  if (asked) return asked;
  if (/\bmenu\b|\bwhat (?:do|does) .* (?:have|serve|sell|offer)\b/.test(t)) return { kind: "menu", restaurant: takeRestaurant(t.replace(/\bmenu (?:of|for|at)\b/, "from")).name };
  if (/\b(restaurants?|places?|eateries)\b/.test(t) && !dishIn(t) && !takeRestaurant(t).name && (seen.question || /\b(best|top|highest|show|list|open|nearest|near|closest|fastest)\b/.test(t))) {
    return { kind: "places", sort: /\b(highest|top|best)\b/.test(t) ? "rating" : /\b(nearest|closest|fastest)\b/.test(t) ? "eta" : "best", cuisine: CUISINES.find(([p]) => p.test(t))?.[1] };
  }

  // Edits to the cart
  if (/\b(remove|delete|drop|take out|hata do|hatao|nikal do)\b/.test(t)) return { kind: "remove", target: dishIn(t) };
  if (/\bundo\b|\b(go|change it|switch) back\b|\bthe (old|previous) one\b|\bwapas\b|\brevert\b/.test(t)) return { kind: "undo" };
  const relative = relativeIn(t);
  const swap =
    t.match(/\b(?:swap|replace|change|switch|exchange)\s+(?:the |my |out )?(.*?)\s+(?:for|with|to|by)\s+(.+)/) ??
    t.match(/^(.*?)\s+(?:ki|ke|ka) (?:jagah|badle)\s+(.+)/);
  if (swap && !new RegExp(`^(${NUM_DO})( plates?)?$`).test(swap[2]!.trim())) {
    return { kind: "swap", target: dishIn(swap[1]!), wish: parseWish(swap[2]!), relative };
  }
  const instead = t.match(/^(.*?)\s*\binstead of\s+(.+)$/);
  if (instead) return { kind: "swap", target: dishIn(instead[2]!), wish: parseWish(instead[1]!), relative };
  if (relative || (!dishIn(t) && /\b(something else|anything else|another option|kuch aur|different)\b/.test(t)) || /\binstead\b/.test(t)) {
    return { kind: "swap", wish: parseWish(t), relative };
  }

  const more = t.match(new RegExp(`\\b(${NUM}|do) (?:more|aur)\\b|\\badd (${NUM}) more\\b`));
  if (more) return { kind: "set_quantity", quantity: toNumber((more[1] ?? more[2])!), relative: true, target: dishIn(t) };
  const set = t.match(new RegExp(`\\b(?:make|change|set|update|keep|reduce|lower|cut|bring|increase|bump)\\b(?: [a-z']+){0,6}? (${NUM_DO})\\b(?! ?(?:min|rs|rupees))`));
  if (set) return { kind: "set_quantity", quantity: toNumber(set[1]!), relative: false, target: dishIn(t) };
  if (/\bdouble (it|that)\b/.test(t)) return { kind: "set_quantity", quantity: 2, relative: false };

  const wish = parseWish(t);
  if (seen.diet) wish.statedDiet = seen.diet;
  if (seen.allergens.length) wish.statedAllergens = seen.allergens;
  return { kind: "order", wish, addition: /\b(also|add|too|as well|along with|saath|aur ek)\b/.test(t) };
}

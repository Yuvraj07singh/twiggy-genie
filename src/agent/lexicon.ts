import dishes from "@data/dishes.json";

/** Words Genie knows, and the clean-up that turns real typing into them: Hindi script, plurals, spellings, typos. */

export const baseName = (name: string) => name.replace(/\s*\((combo|large|regular|special|coastal)\)/gi, "").trim().toLowerCase();

/** Dish names without sizes, longest first, so "butter chicken" is found before "chicken". */
export const DISH_NAMES = [...new Set(dishes.map((d) => baseName(d.name)))].sort((a, b) => b.length - a.length);
const NOT_DISH_WORDS = new Set(["veg", "bowl", "special"]);
/** Every word used in a dish name, so a new dish is understood without editing this file. */
export const DISH_WORDS = new Set(DISH_NAMES.flatMap((n) => n.split(/\s+/)).filter((w) => !NOT_DISH_WORDS.has(w)));

const SPELLINGS: Record<string, string> = {
  murgh: "chicken", murga: "chicken", jhinga: "prawn", shrimp: "prawn", machli: "fish", macchi: "fish", chawal: "rice",
  briyani: "biryani", biriyani: "biryani", noodle: "noodles", panipuri: "pani puri", golgappa: "pani puri", vadapav: "vada pav",
  pavbhaji: "pav bhaji", idly: "idli", dosai: "dosa", chhole: "chole", chola: "chole", schezuan: "schezwan", szechuan: "schezwan", khichadi: "khichdi",
  sumthing: "something", smthing: "something", spicey: "spicy", spicyy: "spicy", tikha: "teekha", vegitarian: "vegetarian",
};

const HINDI: Record<string, string> = {
  मसाला: "masala", डोसा: "dosa", पनीर: "paneer", बिरयानी: "biryani", बिरियानी: "biryani", चिकन: "chicken", मटन: "mutton", अंडा: "egg", इडली: "idli", सांभर: "sambar",
  वड़ा: "vada", वडा: "vada", पाव: "pav", भाजी: "bhaji", पानी: "pani", पूरी: "puri", पुरी: "puri", छोले: "chole", भटूरे: "bhature", दाल: "dal", मखनी: "makhani", बटर: "butter",
  आलू: "aloo", पराठा: "paratha", चावल: "rice", मछली: "fish", झींगा: "prawn", खिचड़ी: "khichdi", गुलाब: "gulab", जामुन: "jamun", रसमलाई: "rasmalai", नूडल्स: "noodles", कढ़ाई: "kadai",
  मुझे: "mujhe", कुछ: "kuch", तीखा: "teekha", मीठा: "meetha", हल्का: "halka", चाहिए: "chahiye", मंगवा: "mangwa", दो: "do", कर: "kar", हाँ: "haan", हां: "haan", नहीं: "nahi", और: "aur",
  एक: "ek", तीन: "teen", चार: "char", पांच: "paanch", खाना: "khana", के: "ke", अंदर: "andar", बिना: "bina", मूंगफली: "peanut", दूध: "milk", सस्ता: "sasta", है: "hai", मेरा: "mera", ऑर्डर: "order", कहाँ: "kahan", रद्द: "cancel",
};

/** Foods people ask for that no restaurant in the catalogue makes. Naming them beats pretending we didn't hear. */
const NOT_SOLD = ["pizza", "burger", "momo", "pasta", "sandwich", "coffee", "tea", "chai", "sushi", "shawarma", "kebab", "samosa", "naan", "roti", "poha", "soup", "maggi", "fries", "taco", "ramen", "steak",
  "falafel", "donut", "waffle", "pancake", "dhokla", "kachori", "rajma", "kheer", "jalebi", "halwa", "kulfi", "milkshake", "smoothie", "lassi", "juice", "coke", "ice cream", "cake", "pastry", "uttapam", "pongal", "thukpa", "wrap", "hot dog", "nachos", "pulao", "haleem", "korma"];
const NOT_SOLD_PATTERN = new RegExp(`\\b(${NOT_SOLD.join("|")})(?:e?s)?\\b`);
export const notSold = (text: string) => text.match(NOT_SOLD_PATTERN)?.[1];

/** English words one letter away from a dish word. */
const LOOKALIKES = new Set(["better", "bitter", "price", "prices", "hurry", "carry", "paper", "party", "early", "prawns", "place", "again", "great", "friend", "friends", "chose", "chill", "choke", "chart", "cheat", "roman", "freed", "chile"]);

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

function cleanWord(word: string): string {
  if (SPELLINGS[word]) return SPELLINGS[word];
  if (DISH_WORDS.has(word)) return word;
  if (word.endsWith("s") && DISH_WORDS.has(word.slice(0, -1))) return word.slice(0, -1);
  if (word.length < 5 || LOOKALIKES.has(word) || notSold(word)) return word;
  const allowed = word.length >= 8 ? 2 : 1;
  return [...DISH_WORDS].find((w) => w.length >= 5 && w[0] === word[0] && distance(word, w) <= allowed) ?? word;
}

/** "मसाला डोसा" -> "masala dosa", "panner buter masala" -> "paneer butter masala", "Biriyanis" -> "biryani". */
export function clean(message: string): string {
  return message.normalize("NFC").toLowerCase().replace(/[’`]/g, "'").replace(/[\u0900-\u097f]+/g, (w) => HINDI[w] ?? w)
    .replace(/[a-z]+/g, cleanWord).replace(/\s+/g, " ").trim();
}

export interface Mention { dish: string; start: number; end: number }

/**
 * Dishes named in a text, in order. Loose dish words next to each other form one mention ("chicken biryani");
 * "and" or a comma between them makes two ("masala dosa and medu vada").
 */
export function findDishes(text: string): Mention[] {
  const found: Mention[] = [];
  let rest = text;
  const take = (dish: string, start: number, length: number) => {
    found.push({ dish, start, end: start + length });
    rest = rest.slice(0, start) + "#".repeat(length) + rest.slice(start + length);
  };
  for (const name of DISH_NAMES) {
    for (let at = rest.search(new RegExp(`\\b${name}\\b`)); at >= 0; at = rest.search(new RegExp(`\\b${name}\\b`))) take(name, at, name.length);
  }
  for (const m of [...rest.matchAll(/[a-z]+/g)]) if (DISH_WORDS.has(m[0])) take(m[0], m.index, m[0].length);
  found.sort((a, b) => a.start - b.start);

  const out: Mention[] = [];
  for (const m of found) {
    const last = out.at(-1);
    const between = last ? text.slice(last.end, m.start) : "";
    const separate = /\b(and|aur|plus|also|or|ya)\b|[,&+]/.test(between);
    if (last && !separate && !(DISH_NAMES.includes(last.dish) && DISH_NAMES.includes(m.dish))) {
      last.dish = [...new Set(`${last.dish} ${m.dish}`.split(" "))].join(" ");
      last.end = m.end;
    } else out.push({ ...m });
  }
  return out;
}

const FILLER = new Set(("a an the some something anything nice good tasty yummy delicious food khana eat eating to order get me i im i'm am want wanna need would like please pls for us can could you find have show give hungry starving bhook lagi lag rahi hai " +
  "surprise dont don't do not know idk whatever your choice recommend suggest up kuch mujhe chahiye accha acha mangwa khilao bhej yaar bhai feel feeling mood what should today now tonight here near hey hi hello genie is are it it's best option " +
  "lunch dinner breakfast snack snacks ok okay so just really very my in of that this else kar kya anything's fine sounds decide pick veg vegetarian jain but only budget meal bhi chalega hi de koi sab").split(" "));
/** Words left over once everything ordinary is removed. Empty means "vague"; not empty means "I missed something". */
export const unknownWords = (text: string) => text.replace(/[^a-z\u0900-\u097f'\s]/g, " ").split(/\s+/).filter((w) => w && !FILLER.has(w));

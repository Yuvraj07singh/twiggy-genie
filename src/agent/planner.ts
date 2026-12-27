import type { Cart, Dish, Preview, SearchResult } from "@/commerce/types";
import { restaurantNames, type SearchInput } from "@/commerce/catalogue";
import { moveTo, type User } from "@/auth/users";
import { blockReason, type Limits } from "@/commerce/guardrails";
import { AREAS, type City } from "@/commerce/places";
import dishes from "@data/dishes.json";
import restaurants from "@data/restaurants.json";
import { clarity, ENOUGH, mergeWish, shouldAsk } from "./policy";
import type { Toolbox } from "./toolbox";
import type { GenieEvent, GenieState } from "./types";
import { baseName } from "./lexicon";
import { understand, type Intent, type Relative, type Understanding, type Wish } from "./understand";

/**
 * The rule planner. It handles yes/no, tracking and simple edits in every mode,
 * and does the whole job when no language model is configured or the model fails.
 * It returns the reply text; tool calls stream out through the toolbox.
 */
export interface Turn {
  user: User;
  state: GenieState;
  tools: Toolbox;
  said: Understanding;
  emit: (e: GenieEvent) => void;
}

type Pick = Dish & { restaurant: string; restaurantId: string; cuisine: string };

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const pretty = (s: string) => s.replace(/_/g, " ");
const describe = (p: Pick) => `${p.name} from ${p.restaurant} (${rupees(p.price)}, ${p.eta_minutes} min)`;

/**
 * An allergy or diet mentioned after dishes were added. Whatever breaks it leaves the cart now, before anything else is
 * read, and the earlier yes-or-no question is void. Runs in code for both planners.
 */
export async function applyNewLimits(turn: Turn, limits: Limits): Promise<string> {
  const cart = await currentCart(turn);
  const clashes = (cart?.items ?? []).filter((i) => blockReason(i, limits));
  for (const line of clashes) await turn.tools.call("update_cart_item", { dish_id: line.dish_id, quantity: 0 });
  if (clashes.length) delete turn.state.pending;
  return clashes.length ? `I took the ${list(clashes.map((c) => c.name))} out of your cart, because it doesn't fit what you just told me. ` : "";
}

export async function planTurn(turn: Turn): Promise<string> {
  const { state, tools, said } = turn;
  const intent = said.intent;
  switch (intent.kind) {
    case "yes": return answerYes(turn);
    case "no": return answerNo(turn);
    case "track": return track(turn);
    case "cancel_order": return cancel(turn);
    case "show_cart": return showCart(turn);
    case "clear_cart":
      delete state.pending;
      await tools.call("clear_cart");
      return "Your cart is empty. What would you like instead?";
    case "usual": return orderUsual(turn);
    case "thanks": return "Anytime. Enjoy your food.";
    case "greeting":
      return hi(turn, `Hi ${turn.user.name.split(" ")[0]}. What are you in the mood for?`, `Namaste! Aaj kya khaana hai?`);
    case "set_quantity": return changeQuantity(turn, intent);
    case "remove": return removeItem(turn, intent.target);
    case "swap": return swapItem(turn, intent);
    case "undo": return undoSwap(turn);
    case "chat": return smallTalk(turn, intent.topic);
    case "ask": return answerQuestion(turn, intent);
    case "places": return listPlaces(turn, intent);
    case "menu": return readMenu(turn, intent.restaurant);
    case "move": return move(turn, intent);
    case "order": return said.question ? suggest(turn, intent.wish) : orderFood(turn, intent.wish, intent.addition);
  }
}

const hi = (turn: Turn, english: string, hinglish: string) => (turn.state.hinglish ? hinglish : english);

// ---------- yes, no, preview ----------

async function answerYes(turn: Turn): Promise<string> {
  const { state, tools } = turn;
  const pending = state.pending;
  if (pending?.kind === "place") {
    const reply = await tools.call("place_order", { confirmation_id: pending.confirmationId, confirm_high_value: pending.second });
    if (reply.ok) {
      delete state.pending;
      const o = reply.data;
      return hi(turn,
        `Ordered. ${o.restaurant.name} has it, and it should reach ${o.deliver_to} in about ${o.eta_minutes} minutes. I'll post updates here.`,
        `Order ho gaya! ${o.restaurant.name} se lagbhag ${o.eta_minutes} minute mein ${o.deliver_to} pahunch jayega.`);
    }
    if (reply.code === "SECOND_CONFIRMATION_REQUIRED") {
      state.pending = { ...pending, second: true };
      const reason = reply.message.split(" Not ordered yet.")[0];
      return `One more check before I order. ${reason} Say yes again to place it, or tell me what to change.`;
    }
    if (reply.code === "CART_CHANGED" || reply.code === "CONFIRMATION_EXPIRED") {
      return `${reply.code === "CART_CHANGED" ? "Your cart changed since I showed it" : "That preview expired"}, so here it is again. ${await preview(turn)}`;
    }
    delete state.pending;
    return reply.message;
  }
  if (pending?.kind === "offer") return addAndPreview(turn, pending.dishId, pending.quantity, true);
  const cart = await tools.call("view_cart");
  if (cart.ok && cart.data.items.length) return `Here's what you have. ${await preview(turn)}`;
  return "There's nothing waiting for a yes. Tell me what you'd like to eat.";
}

function answerNo({ state }: Turn): string {
  const had = state.pending?.kind;
  delete state.pending;
  if (had === "place") return "Okay, I haven't ordered anything. Your cart is still there if you want to change something.";
  return "No problem. What would you like instead?";
}

/** Shows the bill and records what a "yes" would now mean. Every path that fills the cart ends here. */
export async function preview(turn: Turn): Promise<string> {
  const reply = await turn.tools.call("preview_order");
  if (!reply.ok) return reply.message;
  rememberPreview(turn.state, reply.data);
  return previewText(turn, reply.data);
}

export const rememberPreview = (state: GenieState, p: Preview) => {
  state.pending = { kind: "place", confirmationId: p.confirmation_id, second: false };
};

function previewText(turn: Turn, p: Preview): string {
  const items = list(p.items.map((i) => `${i.quantity} × ${i.name}`));
  const over = p.over_budget ? ` That's ${rupees(p.total - p.budget!)} over your usual ${rupees(p.budget!)}.` : "";
  const warn = p.warnings.length ? ` ${p.warnings.join(" ")}` : "";
  return hi(turn,
    `${items} from ${p.restaurant.name}: ${rupees(p.total)}, about ${p.eta_minutes} minutes to ${p.deliver_to}.${over}${warn} Shall I order it?`,
    `${p.restaurant.name} se ${items}: ${rupees(p.total)}, lagbhag ${p.eta_minutes} minute.${over}${warn} Order kar doon?`);
}

async function addAndPreview(turn: Turn, dishId: string, quantity: number, replace: boolean): Promise<string> {
  const added = await turn.tools.call("add_to_cart", { dish_id: dishId, quantity, replace_cart: replace });
  if (!added.ok) {
    delete turn.state.pending;
    return added.message;
  }
  return preview(turn);
}

// ---------- finding a dish ----------

const SIDES = new Set(["jeera rice"]);
/** Overrides the profile budget, which search applies when no price is given. */
const ANY_PRICE = 100_000;

function flatten(result: SearchResult): Pick[] {
  return result.restaurants.flatMap((r) =>
    r.matching_dishes.map((d) => ({ ...d, restaurant: r.name, restaurantId: r.id, cuisine: r.cuisine })));
}

/** Orders candidates for this wish. Rating counts for; waiting and price count against; heat counts for when spice was asked for. */
function rank(picks: Pick[], wish: Wish): Pick[] {
  const open = !wish.dish && !wish.cuisine && !wish.restaurant;
  const mainMeal = open && (wish.meal === "lunch" || wish.meal === "dinner");
  const score = (p: Pick) =>
    p.rating + (baseName(p.name) === wish.dish ? 1 : 0) - p.eta_minutes / (wish.quick ? 7 : 20) - p.price / (wish.cheap ? 60 : 250) + (wish.minSpice ? p.spice_level * 0.3 : 0) -
    (open && SIDES.has(baseName(p.name)) ? 5 : 0) - (mainMeal && p.cuisine === "Street Food" ? 1.5 : 0);
  return picks
    .filter((p) => !(wish.exclude ?? []).some((x) => x.split(" ").every((w) => baseName(p.name).includes(w))))
    .filter((p) => !(open && wish.meal !== "dessert" && p.cuisine === "Desserts")) // "dinner" is not a brownie
    .sort((a, b) => score(b) - score(a));
}

/** What "light", "breakfast" or "snack" suggest when no dish or cuisine was named. A hint, dropped if it finds nothing. */
const cuisineFor = (wish: Wish) =>
  wish.cuisine ?? (wish.dish || wish.restaurant ? undefined
    : wish.light ? "Healthy" : wish.meal === "breakfast" ? "South Indian" : wish.meal === "snack" ? "Street Food" : undefined);

function toSearch(wish: Wish, restaurantId?: string): SearchInput {
  return {
    query: wish.dish, cuisine: cuisineFor(wish), restaurant_id: restaurantId, diet: wish.statedDiet,
    max_price: wish.maxTotal ? Math.floor(wish.maxTotal / (wish.quantity ?? 1)) : undefined,
    max_eta_minutes: wish.maxEta, min_spice: wish.minSpice, max_spice: wish.maxSpice,
    sort_by: wish.cheap ? "price" : wish.quick ? "eta" : undefined, limit: 20,
  };
}

async function search(turn: Turn, input: SearchInput) {
  const args = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  const reply = await turn.tools.call("search_restaurants", args);
  return reply.ok ? reply.data : null;
}

async function orderFood(turn: Turn, said: Wish, addition: boolean): Promise<string> {
  const { state, tools, user } = turn;
  const alreadyAsked = state.asked !== undefined;
  const wish = mergeWish(state.asked, said);

  const saved = turn.said.retracted.filter((a) => user.allergens.includes(a)).map(pretty);
  if (saved.length) return `Your profile says you're allergic to ${list(saved)}, so I'll keep avoiding it. If that's out of date, change it in your profile at the top.`;

  // Nothing usable, and words we didn't recognise: admit it instead of guessing.
  if (clarity(wish) === 0 && turn.said.unknown.length) {
    return `Sorry, I didn't follow that. Tell me a dish, a cuisine or a budget, like "paneer biryani" or "something spicy under ₹300".`;
  }
  delete state.asked;

  const cart = await tools.call("view_cart");
  const current = cart.ok && cart.data.items.length ? cart.data : null;

  let restaurantId: string | undefined;
  if (wish.restaurant) {
    const found = await findRestaurant(user.city, wish.restaurant);
    if (found.id === null) return found.message;
    restaurantId = found.id;
  } else if (addition && current) {
    restaurantId = current.restaurant!.id;
  }

  // "I'm allergic to peanuts" on its own is information, not an order.
  if (said.statedAllergens && clarity({ ...wish, statedAllergens: undefined, statedDiet: undefined }) === 0 && turn.said.personal) {
    const noted = `Noted: no ${list(said.statedAllergens.map(pretty))} for the rest of this chat. Add it to your profile to make it permanent.`;
    return current ? `${noted} ${await preview(turn)}` : `${noted} What would you like to eat?`;
  }
  if (shouldAsk(wish, alreadyAsked)) {
    state.asked = wish;
    delete state.pending;
    return clarifyingQuestion(turn, wish);
  }
  if (wish.mixed && !wish.group) {
    state.asked = { ...wish, mixed: undefined, quantity: undefined };
    return `Sure${wish.quantity ? `, for ${wish.quantity}` : ""}. How many vegetarian and how many non-vegetarian? For example: "4 veg 2 non-veg".`;
  }
  if (wish.group) return orderForGroup(turn, wish, restaurantId);
  if (wish.items) return orderSeveral(turn, wish.items.map((i) => ({ label: `${i.veg ? "veg " : ""}${i.dish}`, query: i.dish, quantity: i.quantity, diet: i.veg ? ("veg" as const) : undefined })), wish, addition ? current : null, restaurantId);
  if (wish.unsold && !wish.dish) return notOnTwiggy(turn, wish);

  const result = await search(turn, toSearch(wish, restaurantId));
  if (!result) return "I couldn't reach the menus just now. Try again in a moment.";
  let picks = rank(flatten(result), wish);
  // "healthy bowl with chicken": the named food decides what is possible, "healthy" decides between them.
  if (wish.light && wish.dish) picks.sort((a, b) => Number(b.cuisine === "Healthy") - Number(a.cuisine === "Healthy"));

  if (!picks.length) picks = await withoutHint(turn, wish, restaurantId);
  // The user's default budget applied. For several plates of a named dish, show the real price and let them decide.
  if (!picks.length && !wish.maxTotal && user.budget !== null) {
    const any = await search(turn, { ...toSearch(wish, restaurantId), max_price: ANY_PRICE });
    if (any) picks = rank(flatten(any), wish).sort((a, b) => a.price - b.price);
  }
  if (!picks.length) return nothingFits(turn, wish, result, restaurantId);

  const best = picks[0]!;
  const keep = addition && current !== null && current.restaurant!.id === best.restaurantId;
  const text = await addAndPreview(turn, best.id, wish.quantity ?? 1, !keep);
  if (!state.pending) return text;
  state.why = explain(best, wish, picks.length);
  const missing = wish.unsold ? `Nobody on Twiggy sells ${wish.unsold} in ${user.city}. ` : "";
  const replaced = current && !keep ? `I replaced your ${list(current.items.map((i) => i.name))}. ` : "";
  const others = distinct(picks.slice(1), best).slice(0, 2);
  return missing + replaced + text + (others.length ? ` Other good options: ${list(others.map((p) => `${p.name} at ${p.restaurant} (${rupees(p.price)})`))}.` : "");
}

/** Not every city has a healthy kitchen or street food. Look again without the hint; for "light", a mild dish is the next best thing. */
async function withoutHint(turn: Turn, wish: Wish, restaurantId?: string): Promise<Pick[]> {
  const cuisine = cuisineFor(wish);
  if (!cuisine || (wish.cuisine === cuisine && cuisine !== "Healthy")) return [];
  const plain: Wish = { ...wish, light: undefined, cuisine: undefined, meal: "lunch" };
  const found = await search(turn, { ...toSearch(plain, restaurantId), max_spice: wish.light ? 1 : wish.maxSpice });
  return found ? rank(flatten(found), plain) : [];
}

const explain = (p: Pick, wish: Wish, choices: number) =>
  `I compared ${choices} dishes that fit what you asked and your diet. ${p.name} came out on top because it's rated ${p.rating}, costs ${rupees(p.price)} and arrives in ${p.eta_minutes} minutes` +
  `${wish.minSpice ? `, and its spice level is ${p.spice_level} out of 5` : ""}.`;

// ---------- several dishes in one message ----------

interface Want { label: string; query: string; quantity: number; diet?: "veg" }

/** One order comes from one restaurant, so this finds the best place that has everything. */
async function orderSeveral(turn: Turn, wants: Want[], wish: Wish, cart: Cart | null, restaurantId?: string): Promise<string> {
  const { state, tools } = turn;
  const notes: string[] = [];
  const options: { want: Want; at: Map<string, Pick> }[] = [];
  // "5 chicken and 3 veg biryani": "veg" describes one dish there, not the whole order.
  const everyone = wants.some((w) => w.diet) ? undefined : wish.statedDiet;
  for (const want of wants) {
    const found = await search(turn, {
      query: want.query || undefined, diet: want.diet ?? everyone, restaurant_id: restaurantId, max_price: ANY_PRICE,
      min_spice: wish.minSpice, max_spice: wish.maxSpice, max_eta_minutes: wish.maxEta, limit: 20,
    });
    const at = new Map<string, Pick>();
    for (const p of found ? rank(flatten(found), { ...wish, dish: want.query || undefined }) : []) if (!at.has(p.restaurantId)) at.set(p.restaurantId, p);
    if (at.size) options.push({ want, at });
    else notes.push(found?.hidden.length ? `I left out the ${want.label}: every option ${list(found.hidden.map((h) => h.reason))}.` : `I couldn't find ${want.label}${restaurantId ? " there" : ` in ${turn.user.city}`}.`);
  }
  if (!options.length) return `${notes.join(" ")} What else would you like?`;

  const combos = [...options[0]!.at.keys()].filter((id) => options.every((o) => o.at.has(id))).map((id) => {
    const lines = options.map((o) => ({ pick: o.at.get(id)!, quantity: o.want.quantity }));
    const total = lines.reduce((n, l) => n + l.pick.price * l.quantity, 0);
    const quality = lines.reduce((n, l) => n + l.pick.rating, 0) / lines.length;
    return { lines, total, score: quality - Math.max(...lines.map((l) => l.pick.eta_minutes)) / 20 - total / 1000 };
  });
  if (!combos.length) {
    const firsts = options.map((o) => [...o.at.values()][0]!);
    offer(turn, firsts[0]!, options[0]!.want.quantity);
    return `No single place near you has ${list(options.map((o) => o.want.label))}, and one order comes from one restaurant. I can get ${list(firsts.map(describe))} as separate orders. Want to start with the ${firsts[0]!.name}?`;
  }
  const affordable = wish.maxTotal ? combos.filter((c) => c.total <= wish.maxTotal!) : combos;
  if (!affordable.length) notes.push(`Nothing with all of that comes in under ${rupees(wish.maxTotal!)}. This is the cheapest.`);
  const best = affordable.length ? affordable.sort((a, b) => b.score - a.score)[0]! : combos.sort((a, b) => a.total - b.total)[0]!;

  const keep = cart?.restaurant?.id === best.lines[0]!.pick.restaurantId;
  for (const [i, line] of best.lines.entries()) {
    const added = await tools.call("add_to_cart", { dish_id: line.pick.id, quantity: line.quantity, replace_cart: i === 0 && !keep });
    if (!added.ok) return added.message;
  }
  state.why = `${best.lines[0]!.pick.restaurant} is the best-rated quick option that has ${list(options.map((o) => o.want.label))} together.`;
  return [...notes, await preview(turn)].join(" ");
}

async function orderForGroup(turn: Turn, wish: Wish, restaurantId?: string): Promise<string> {
  const { veg, nonveg } = wish.group!;
  const dish = wish.dish ?? "";
  if ((turn.state.diet ?? turn.user.diet) !== "nonveg") return `Your profile is ${turn.user.diet}, so I can only order food that fits it. I can get ${veg + nonveg} vegetarian plates. What would you all like?`;
  return orderSeveral(turn, [{ label: "a vegetarian dish", query: dish || (wish.cuisine ?? ""), diet: "veg", quantity: veg }, { label: "a chicken dish", query: `chicken ${dish}`.trim(), quantity: nonveg }], wish, null, restaurantId);
}

/** Pizza, momos, coffee: say it isn't sold, and offer something without putting it in the cart. */
async function notOnTwiggy(turn: Turn, wish: Wish): Promise<string> {
  const found = await search(turn, toSearch({ ...wish, unsold: undefined }));
  const picks = found ? distinct(rank(flatten(found), {})).slice(0, 2) : [];
  if (picks[0]) offer(turn, picks[0], wish.quantity);
  return `Nobody on Twiggy sells ${wish.unsold} in ${turn.user.city}, so I haven't added anything.${picks[0] ? ` Popular near you: ${list(picks.map(describe))}. Want the ${picks[0].name}?` : ""}`;
}

/** A question gets options in words. Nothing goes in the cart until the user picks one. */
async function suggest(turn: Turn, wish: Wish): Promise<string> {
  // "what's in it?" with a bill on screen is about that bill, not a request for something new.
  if (clarity(wish) < ENOUGH && turn.state.pending?.kind === "place") return showCart(turn);
  if (wish.unsold && !wish.dish) return notOnTwiggy(turn, wish);
  const found = await search(turn, toSearch(wish));
  let picks = found ? distinct(rank(flatten(found), wish)).slice(0, 3) : [];
  if (!picks.length) picks = distinct(await withoutHint(turn, wish)).slice(0, 3);
  if (!picks[0]) return found ? nothingFits(turn, wish, found) : "I couldn't reach the menus just now. Try again in a moment.";
  offer(turn, picks[0], wish.quantity);
  return `These fit your diet and allergies: ${list(picks.map(describe))}. Want the ${picks[0].name}?`;
}

/** Different dishes, not three sizes of the same one. */
function distinct(picks: Pick[], ...taken: Pick[]): Pick[] {
  const seen = new Set(taken.map((p) => baseName(p.name)));
  return picks.filter((p) => !seen.has(baseName(p.name)) && seen.add(baseName(p.name)));
}

function clarifyingQuestion(turn: Turn, wish: Wish): string {
  if (wish.quantity && !wish.meal) return hi(turn, `${wish.quantity} of what? Name a dish and I'll find the best one near you.`, `Kya cheez ${wish.quantity}? Dish ka naam batao.`);
  const examples = { veg: "a dosa, paneer butter masala or a biryani", jain: "millet khichdi, idli or paneer butter masala", eggetarian: "egg biryani, a dosa or a curry", nonveg: "a biryani, butter chicken or a kathi roll" }[turn.user.diet];
  return hi(turn, `Happy to. What sounds good: ${examples}?`, `Zaroor. Kya khaoge: teekha, halka, ya meetha?`);
}

async function findRestaurant(city: string, name: string): Promise<{ id: string; message?: undefined } | { id: null; message: string }> {
  const all = await restaurantNames(city);
  const wanted = name.toLowerCase();
  const exact = all.find((r) => r.name.toLowerCase() === wanted) ?? all.find((r) => r.name.toLowerCase().replace(/ \d+$/, "") === wanted);
  if (exact?.is_open) return { id: exact.id };
  if (exact) return { id: null, message: `${exact.name} is closed right now, so I can't order from there. Shall I look for something similar?` };
  const words = wanted.split(" ");
  const close = all
    .filter((r) => r.is_open)
    .map((r) => ({ r, overlap: r.name.toLowerCase().split(" ").filter((w) => words.includes(w)).length }))
    .filter((x) => x.overlap > 0).sort((a, b) => b.overlap - a.overlap).slice(0, 3).map((x) => `${x.r.name} (${x.r.cuisine})`);
  const asked = name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return { id: null, message: `I can't find ${asked} in ${city}, and I don't want to guess.${close.length ? ` Did you mean ${close.join(" or ")}?` : " Tell me a dish and I'll find a good place."}` };
}

// ---------- nothing fits ----------

const cuisineOfRestaurant = new Map(restaurants.map((r) => [r.id, r.cuisine]));
const knownDish = (words: string) => dishes.find((d) => words.split(" ").every((w) => baseName(d.name).includes(w)));
/** "prawn curry" -> "Seafood", so an alternative can stay close to what was asked for. */
const cuisineOfDish = (words: string) => cuisineOfRestaurant.get(knownDish(words)?.restaurant_id ?? "");

async function nothingFits(turn: Turn, wish: Wish, result: SearchResult, restaurantId?: string): Promise<string> {
  const what = wish.dish ?? (wish.cuisine === "Desserts" ? "dessert" : wish.cuisine ? `${wish.cuisine} food` : "that");

  // 1. It exists, but misses the price, time or heat asked for. Say which, and offer the closest.
  const relaxed = await search(turn, { ...toSearch(wish, restaurantId), max_price: ANY_PRICE, max_eta_minutes: undefined, min_spice: undefined, max_spice: undefined });
  const near = relaxed ? rank(flatten(relaxed), wish) : [];
  if (near.length) {
    const misses = (p: Pick) => [
      wish.maxTotal && p.price * (wish.quantity ?? 1) > wish.maxTotal && `costs ${rupees(p.price * (wish.quantity ?? 1))}`,
      wish.maxEta && p.eta_minutes > wish.maxEta && `takes ${p.eta_minutes} minutes`,
      wish.minSpice && p.spice_level < wish.minSpice && "isn't very spicy",
      wish.maxSpice !== undefined && p.spice_level > wish.maxSpice && "is spicier",
    ].filter(Boolean) as string[];
    const closest = near.slice().sort((a, b) => misses(a).length - misses(b).length || a.price - b.price)[0]!;
    offer(turn, closest, wish.quantity);
    return `Nothing matches all of that right now. The closest is ${describe(closest)}, but it ${list(misses(closest)) || "is a little off"}. Want that one?`;
  }

  // 2. It exists, but this user must not eat it. Refuse, say why, and offer something safe.
  const alternatives = await findAlternatives(turn, wish);
  if (alternatives[0]) offer(turn, alternatives[0], wish.quantity);
  const offers = alternatives.length
    ? ` Safe options near you: ${list(alternatives.map(describe))}. Want the ${alternatives[0]!.name}?`
    : " Tell me something else you like and I'll look.";
  const reasons = result.hidden.map((h) => h.reason);
  if (reasons.length) {
    const allergic = [...turn.user.allergens, ...(turn.state.avoid ?? [])].some((a) => reasons.includes(`contains ${pretty(a)}`));
    const clash = allergic ? "and you're allergic to that" : `which doesn't fit your ${turn.state.diet ?? turn.user.diet} diet`;
    return `I won't order ${what} for you. Every option I found ${list(reasons)}, ${clash}.${offers}`;
  }
  return `I couldn't find ${what}${restaurantId ? " at that restaurant" : ` in ${turn.user.city}: nobody on Twiggy sells it there`}.${offers}`;
}

function offer(turn: Turn, p: Pick, quantity = 1) {
  turn.state.pending = { kind: "offer", dishId: p.id, name: p.name, quantity };
}

/** Words that say little on their own: "crab masala" should not lead to a masala dosa. */
const VAGUE = new Set(["masala", "curry", "fry", "butter", "dum", "special"]);

/** Closest safe dishes: drop leading words ("egg fried rice" -> "fried rice"), then the same cuisine, then anything similar in heat. */
async function findAlternatives(turn: Turn, wish: Wish): Promise<Pick[]> {
  const words = wish.dish?.split(" ") ?? [];
  const cuisine = wish.cuisine ?? (wish.dish && cuisineOfDish(wish.dish));
  const price = wish.maxTotal ? Math.floor(wish.maxTotal / (wish.quantity ?? 1)) : undefined;
  const attempts: SearchInput[] = [
    ...words.slice(1).map((_, i) => words.slice(i + 1).join(" ")).concat(words.slice(0, -1)).filter((q) => !VAGUE.has(q)).map((query) => ({ query })),
    ...(cuisine && wish.dish ? [{ cuisine }] : []),
    { min_spice: cuisine === "Chinese" ? 3 : undefined },
  ];
  const type = wish.dish && knownDish(wish.dish)?.veg_type;
  for (const attempt of attempts) {
    const found = await search(turn, { ...attempt, diet: wish.statedDiet, max_price: price, limit: 20 });
    const picks = found ? distinct(rank(flatten(found), { minSpice: attempt.min_spice, cuisine: attempt.cuisine, dish: attempt.query })) : [];
    // Someone who wanted prawns would sooner have fish than a vegetable thali.
    if (picks.length) return picks.sort((a, b) => Number(b.veg_type === type) - Number(a.veg_type === type)).slice(0, 2);
  }
  return [];
}

// ---------- editing the cart ----------

type Line = Cart["items"][number];

/** The line a message refers to. Null with a reason when it is unclear. */
function pickLine(cart: Cart | null, target?: string): { line: Line } | { line: null; message: string } {
  if (!cart?.items.length) return { line: null, message: "Your cart is empty, so there's nothing to change yet. What would you like to order?" };
  if (!target) {
    if (cart.items.length === 1) return { line: cart.items[0]! };
    return { line: null, message: `Which one: ${cart.items.map((i) => i.name).join(" or ")}?` };
  }
  const words = target.split(" ");
  const line = cart.items.find((i) => words.every((w) => i.name.toLowerCase().includes(w))) ?? cart.items.find((i) => words.some((w) => i.name.toLowerCase().includes(w)));
  return line ? { line } : { line: null, message: `There's no ${target} in your cart. You have ${list(cart.items.map((i) => i.name))}.` };
}

const currentCart = async (turn: Turn) => {
  const reply = await turn.tools.call("view_cart");
  return reply.ok ? reply.data : null;
};

async function changeQuantity(turn: Turn, intent: Extract<Intent, { kind: "set_quantity" }>): Promise<string> {
  const cart = await currentCart(turn);
  // "make it two" can answer an offer that is not in the cart yet
  if (turn.state.pending?.kind === "offer") return addAndPreview(turn, turn.state.pending.dishId, intent.quantity, true);
  if (!cart?.items.length) {
    turn.state.asked = { quantity: intent.quantity, ...(intent.target && { dish: intent.target }) };
    if (intent.target) return orderFood(turn, turn.state.asked, false);
    return clarifyingQuestion(turn, turn.state.asked);
  }
  const found = pickLine(cart, intent.target);
  if (!found.line) return found.message;
  const quantity = intent.relative ? found.line.quantity + intent.quantity : intent.quantity;
  const reply = await turn.tools.call("update_cart_item", { dish_id: found.line.dish_id, quantity });
  return reply.ok ? preview(turn) : reply.message;
}

async function removeItem(turn: Turn, target?: string): Promise<string> {
  const found = pickLine(await currentCart(turn), target);
  if (!found.line) return found.message;
  delete turn.state.pending;
  const reply = await turn.tools.call("update_cart_item", { dish_id: found.line.dish_id, quantity: 0 });
  if (!reply.ok) return reply.message;
  return reply.data.items.length ? `Removed the ${found.line.name}. ${await preview(turn)}` : `Removed the ${found.line.name}. Your cart is empty now. What would you like instead?`;
}

async function swapItem(turn: Turn, intent: Extract<Intent, { kind: "swap" }>): Promise<string> {
  const cart = await currentCart(turn);
  // "something cheaper" with nothing in the cart is simply a request
  if (!cart?.items.length) return orderFood(turn, { ...intent.wish, cheap: intent.relative === "cheaper" || undefined }, false);
  const found = pickLine(cart, intent.target);
  if (!found.line) return found.message;
  const old = found.line;
  const wish = relativeWish(intent.wish, intent.relative, old);
  if (wish.maxSpice !== undefined && wish.maxSpice < 0) return `${old.name} has no heat at all already. Want something different anyway? Name a dish.`;

  const alone = cart!.items.length === 1;
  const same = await search(turn, toSearch({ ...wish, quantity: undefined, maxTotal: undefined }, cart!.restaurant!.id));
  let picks = same ? swapChoices(flatten(same), old, intent.relative, wish) : [];
  if (!picks.length && alone) {
    const elsewhere = await search(turn, { ...toSearch(wish), cuisine: wish.cuisine ?? (wish.dish ? undefined : cuisineOfDish(baseName(old.name))) });
    picks = elsewhere ? swapChoices(flatten(elsewhere), old, intent.relative, wish) : [];
  }
  const best = picks[0];
  if (!best) return `I couldn't find a swap for the ${old.name}${alone ? "" : ` at ${cart!.restaurant!.name}`} that fits. Your cart is unchanged.`;

  // Add first, remove second: if the new dish is refused, the old one is still there.
  const moving = best.restaurantId !== cart!.restaurant!.id;
  const added = await turn.tools.call("add_to_cart", { dish_id: best.id, quantity: wish.quantity ?? old.quantity, replace_cart: moving });
  if (!added.ok) return added.message;
  if (!moving) await turn.tools.call("update_cart_item", { dish_id: old.dish_id, quantity: 0 });
  turn.state.swappedOut = { dishId: old.dish_id, quantity: old.quantity, putInId: best.id, otherRestaurant: moving };
  turn.state.why = explain(best, wish, picks.length);
  const why = intent.relative === "less_spicy" ? ` (spice ${best.spice_level} instead of ${old.spice_level})` : intent.relative === "cheaper" ? ` (${rupees(best.price)} instead of ${rupees(old.unit_price)})` : "";
  return `Swapped the ${old.name} for ${best.name}${why}. ${await preview(turn)}`;
}

/** "go back to the paneer": puts the swapped-out dish back exactly as it was. */
async function undoSwap(turn: Turn): Promise<string> {
  const last = turn.state.swappedOut;
  if (!last) return "There's no swap to undo. Tell me which dish you'd like.";
  const added = await turn.tools.call("add_to_cart", { dish_id: last.dishId, quantity: last.quantity, replace_cart: last.otherRestaurant });
  if (!added.ok) return added.message;
  if (!last.otherRestaurant) await turn.tools.call("update_cart_item", { dish_id: last.putInId, quantity: 0 });
  delete turn.state.swappedOut;
  return `Done, it's back. ${await preview(turn)}`;
}

function relativeWish(wish: Wish, relative: Relative | undefined, old: Line): Wish {
  if (relative === "less_spicy") return { ...wish, minSpice: undefined, maxSpice: old.spice_level - 1 };
  if (relative === "more_spicy") return { ...wish, maxSpice: undefined, minSpice: Math.min(5, old.spice_level + 1) };
  return wish;
}

function swapChoices(picks: Pick[], old: Line, relative: Relative | undefined, wish: Wish): Pick[] {
  const fits = picks.filter((p) => p.id !== old.dish_id && (relative !== "cheaper" || p.price < old.unit_price) && (relative || wish.dish || baseName(p.name) !== baseName(old.name)));
  return rank(fits, wish);
}

// ---------- orders ----------

async function showCart(turn: Turn): Promise<string> {
  const cart = await currentCart(turn);
  return cart?.items.length ? preview(turn) : "Your cart is empty. What would you like?";
}

async function track(turn: Turn): Promise<string> {
  const reply = await turn.tools.call("track_order");
  if (!reply.ok) return reply.message;
  const o = reply.data;
  const say = {
    PLACED: "is placed and waiting for the restaurant", ACCEPTED: "was accepted by the restaurant", PREPARING: "is being cooked",
    OUT_FOR_DELIVERY: "is on its way", DELIVERED: "was delivered", CANCELLED: "was cancelled",
  }[o.status];
  return `Your ${o.restaurant.name} order ${say}.`;
}

async function cancel(turn: Turn): Promise<string> {
  const latest = await turn.tools.call("track_order");
  if (!latest.ok) return latest.message;
  if (latest.data.status === "CANCELLED") return "Your last order is already cancelled.";
  const reply = await turn.tools.call("cancel_order", { order_id: latest.data.order_id });
  return reply.ok ? `Cancelled your ${reply.data.restaurant.name} order. You won't be charged.` : reply.message;
}

async function orderUsual(turn: Turn): Promise<string> {
  const reply = await turn.tools.call("get_order_history", { limit: 5 });
  if (!reply.ok) return reply.message;
  const last = reply.data.orders.find((o) => o.status !== "CANCELLED");
  const dish = reply.data.usual?.dish_id ?? last?.items[0]?.dish_id;
  if (!dish) return "You haven't ordered with me yet, so I don't know your usual. What do you feel like today?";
  return addAndPreview(turn, dish, 1, true);
}

// ---------- questions, places and talk ----------

async function answerQuestion(turn: Turn, q: Extract<Intent, { kind: "ask" }>): Promise<string> {
  const cart = await currentCart(turn);
  if (q.topic === "why") return turn.state.why && cart?.items.length ? `${turn.state.why} Want me to change anything?` : "I haven't picked anything yet. Tell me what you feel like and I'll explain my choice.";
  if (q.topic === "time" && !cart?.items.length) return track(turn);
  if ((q.topic === "price" || q.topic === "time") && !q.dish) return showCart(turn);

  if (q.topic === "rating") {
    if (!cart?.restaurant) return "Which restaurant do you mean? Ask for the highest rated and I'll list them.";
    const menu = await turn.tools.call("get_menu", { restaurant_id: cart.restaurant.id });
    if (!menu.ok) return menu.message;
    const dishes = cart.items.map((i) => `${i.name} ${menu.data.dishes.find((d) => d.id === i.dish_id)?.rating ?? "unrated"}`);
    return `${cart.restaurant.name} is rated ${menu.data.restaurant.rating} out of 5, and ${list(dishes)}. Shall I go ahead?`;
  }
  if (q.topic === "compare") {
    const best: Pick[] = [];
    const missing: string[] = [];
    for (const dish of q.dishes ?? []) {
      const found = await search(turn, { query: dish, max_price: ANY_PRICE, sort_by: "price", limit: 20 });
      const cheapest = found && flatten(found).sort((a, b) => a.price - b.price)[0];
      if (cheapest) best.push(cheapest);
      else missing.push(`I couldn't find ${dish} that fits you in ${turn.user.city}.`);
    }
    best.sort((a, b) => a.price - b.price);
    if (!best[0]) return missing.join(" ");
    offer(turn, best[0]);
    const facts = best.map((p) => `${describe(p).slice(0, -1)}, spice ${p.spice_level}, rated ${p.rating})`);
    return `${[...missing, `Cheapest of each: ${list(facts)}.`].join(" ")} Want the ${best[0].name}?`;
  }

  const inCart = cart?.items.filter((i) => !q.dish || q.dish.split(" ").every((w) => i.name.toLowerCase().includes(w))) ?? [];
  let facts: { name: string; allergens: string[]; spice_level: number; text: string }[] = inCart.map((i) => ({ ...i, text: `${i.name} (${rupees(i.unit_price)})` }));
  if (!facts.length && q.dish) {
    const found = await search(turn, { query: q.dish, max_price: ANY_PRICE, limit: 20 });
    facts = distinct(found ? rank(flatten(found), { dish: q.dish }) : []).slice(0, 2).map((p) => ({ ...p, text: describe(p) }));
    if (!facts.length) return found?.hidden.length ? `Every ${q.dish} I can find ${list(found.hidden.map((h) => h.reason))}, so it isn't one for you.` : `I couldn't find ${q.dish} in ${turn.user.city}.`;
  }
  if (!facts.length) return "Which dish do you mean?";

  const allergensOf = (f: { allergens: string[] }) => (f.allergens.length ? list(f.allergens.map(pretty)) : "no allergens");
  if (q.topic === "ingredients") {
    return `Menus here don't list ingredients, only allergens and spice. ${facts.map((f) => `${f.name} lists ${allergensOf(f)}, spice ${f.spice_level} of 5`).join("; ")}.`;
  }
  if (q.topic === "spice") return `${facts.map((f) => `${f.name} is ${f.spice_level} out of 5 for spice, so ${f.spice_level >= 3 ? "yes, it's spicy" : f.spice_level === 2 ? "it's medium" : "it's mild"}`).join("; ")}.`;
  if (q.topic === "allergens") {
    const asked = list(q.allergens.map(pretty));
    const lines = facts.map((f) => {
      const hits = q.allergens.filter((a) => f.allergens.includes(a));
      return hits.length ? `${f.name} contains ${list(hits.map(pretty))}` : `${f.name} doesn't list ${asked}`;
    });
    return `${lines.join("; ")}. That's from the menu, which can't rule out traces in the kitchen.`;
  }
  return `${facts.map((f) => f.text).join("; ")}.`;
}

async function listPlaces(turn: Turn, q: Extract<Intent, { kind: "places" }>): Promise<string> {
  const found = await search(turn, { cuisine: q.cuisine, sort_by: q.sort, max_price: ANY_PRICE, limit: 20 });
  if (!found?.restaurants.length) return `Nothing${q.cuisine ? ` for ${q.cuisine}` : ""} is open in ${turn.user.city} that fits your diet and allergies.`;
  const top = found.restaurants.slice(0, 3).map((r) => `${r.name} (${r.cuisine}, rated ${r.rating}, ${r.travel_minutes} min away)`);
  return `${found.total_restaurants} places in ${turn.user.city} are open with food you can eat. ${q.sort === "rating" ? "Highest rated" : q.sort === "eta" ? "Quickest" : "Good picks"}: ${list(top)}. Name one to see its menu, or tell me a dish.`;
}

async function readMenu(turn: Turn, name?: string): Promise<string> {
  let id: string | undefined;
  if (name) {
    const found = await findRestaurant(turn.user.city, name);
    if (found.id === null) return found.message;
    id = found.id;
  } else id = (await currentCart(turn))?.restaurant?.id;
  if (!id) return "Which restaurant's menu would you like to see?";
  const reply = await turn.tools.call("get_menu", { restaurant_id: id });
  if (!reply.ok) return reply.message;
  const cheapest = new Map<string, number>();
  for (const d of reply.data.dishes) {
    if (!d.orderable) continue;
    const base = d.name.replace(/\s*\((Combo|Large|Regular|Special)\)/, "");
    cheapest.set(base, Math.min(cheapest.get(base) ?? Infinity, d.price));
  }
  if (!cheapest.size) return `${reply.data.restaurant.name} has nothing that fits your diet and allergies.`;
  return `${reply.data.restaurant.name} has, for you: ${list([...cheapest].map(([dish, price]) => `${dish} from ${rupees(price)}`))}. What would you like?`;
}

/** Changes where the order goes. Only this code can: no tool takes an address, so nothing in a menu can redirect food. */
async function move(turn: Turn, intent: Extract<Intent, { kind: "move" }>): Promise<string> {
  const { user } = turn;
  const areas = Object.keys(AREAS[user.city as City]);
  if (!intent.to) return `I can deliver to these parts of ${user.city}: ${list(areas)}. Tell me one, or put your exact address in your profile at the top.`;
  if (intent.to.city !== user.city) return `${intent.to.area} is in ${intent.to.city}, and you're set to ${user.city}. Change your city in your profile at the top, because the restaurants change with it.`;
  if (intent.to.area !== user.area) {
    turn.user = await moveTo(user, intent.to.area);
    turn.emit({ type: "profile", user: turn.user });
  }
  const moved = `I'll deliver to ${turn.user.address}.`;
  const rest = understand(intent.rest);
  if (rest.intent.kind === "order" && clarity(rest.intent.wish) >= ENOUGH) return `${moved} ${await orderFood(turn, rest.intent.wish, rest.intent.addition)}`;
  const cart = await currentCart(turn);
  return cart?.items.length ? `${moved} ${await preview(turn)}` : `${moved} What would you like to eat?`;
}

async function smallTalk(turn: Turn, topic: Extract<Intent, { kind: "chat" }>["topic"]): Promise<string> {
  switch (topic) {
    case "kitchen_note": {
      const cart = await currentCart(turn);
      return `I can't pass cooking notes to the kitchen, so dishes come as listed.${cart?.items.length ? " Your cart is unchanged. Shall I go ahead, or find something else?" : " What would you like?"}`;
    }
    case "help": return "I find food near you that fits your diet, allergies, budget and time, and order it once you say yes. I can also swap dishes, change quantities or your delivery area, read out a menu, and track or cancel an order. What are you in the mood for?";
    case "who": return "I'm Genie, Twiggy's ordering assistant. I'm software, not a person. What can I get you to eat?";
    case "joke": return "Why did the dosa blush? It saw the chutney dressing. Hungry yet?";
    case "mood": return hi(turn, "Ready to find you something good. What are you craving?", "Main badhiya! Aap batao, kya khaoge?");
  }
}

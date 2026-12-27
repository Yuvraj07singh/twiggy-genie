import type { Cart, Dish, Preview, SearchResult } from "@/commerce/types";
import { restaurantNames, type SearchInput } from "@/commerce/catalogue";
import type { User } from "@/auth/users";
import dishes from "@data/dishes.json";
import restaurants from "@data/restaurants.json";
import { clarity, ENOUGH, mergeWish, shouldAsk } from "./policy";
import type { Toolbox } from "./toolbox";
import type { GenieState } from "./types";
import { baseName, type Intent, type Relative, type Understanding, type Wish } from "./understand";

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
}

type Pick = Dish & { restaurant: string; restaurantId: string; cuisine: string };

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const pretty = (s: string) => s.replace(/_/g, " ");
const describe = (p: Pick) => `${p.name} from ${p.restaurant} (${rupees(p.price)}, ${p.eta_minutes} min)`;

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
    .filter((p) => !(open && wish.meal !== "dessert" && p.cuisine === "Desserts")) // "dinner" is not a brownie
    .sort((a, b) => score(b) - score(a));
}

const cuisineFor = (wish: Wish) =>
  wish.cuisine ?? (wish.dish || wish.restaurant ? undefined
    : wish.light ? "Healthy" : wish.meal === "breakfast" ? "South Indian" : wish.meal === "snack" ? "Street Food" : undefined);

function toSearch(wish: Wish, restaurantId?: string): SearchInput {
  return {
    query: wish.dish, cuisine: cuisineFor(wish), restaurant_id: restaurantId,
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

  if (shouldAsk(wish, alreadyAsked)) {
    state.asked = wish;
    delete state.pending;
    return clarifyingQuestion(turn, wish);
  }

  const result = await search(turn, toSearch(wish, restaurantId));
  if (!result) return "I couldn't reach the menus just now. Try again in a moment.";
  let picks = rank(flatten(result), wish);
  // "healthy bowl with chicken": the named food decides what is possible, "healthy" decides between them.
  if (wish.light && wish.dish) picks.sort((a, b) => Number(b.cuisine === "Healthy") - Number(a.cuisine === "Healthy"));

  // The user's default budget applied. For several plates of a named dish, show the real price and let them decide.
  if (!picks.length && !wish.maxTotal && user.budget !== null) {
    const any = await search(turn, { ...toSearch(wish, restaurantId), max_price: 100_000 });
    if (any) picks = rank(flatten(any), wish).sort((a, b) => a.price - b.price);
  }
  if (!picks.length) return nothingFits(turn, wish, result, restaurantId);

  const best = picks[0]!;
  const keep = addition && current !== null && current.restaurant!.id === best.restaurantId;
  const text = await addAndPreview(turn, best.id, wish.quantity ?? 1, !keep);
  if (!state.pending) return text;
  const replaced = current && !keep ? `I replaced your ${list(current.items.map((i) => i.name))}. ` : "";
  const others = distinct(picks.slice(1), best).slice(0, 2);
  return replaced + text + (others.length ? ` Other good options: ${list(others.map((p) => `${p.name} at ${p.restaurant} (${rupees(p.price)})`))}.` : "");
}

/** A question gets options in words. Nothing goes in the cart until the user picks one. */
async function suggest(turn: Turn, wish: Wish): Promise<string> {
  // "what's in it?" with a bill on screen is about that bill, not a request for something new.
  if (clarity(wish) < ENOUGH && turn.state.pending?.kind === "place") return showCart(turn);
  const found = await search(turn, toSearch(wish));
  const picks = found ? distinct(rank(flatten(found), wish)).slice(0, 3) : [];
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
  const relaxed = await search(turn, { ...toSearch(wish, restaurantId), max_price: 100_000, max_eta_minutes: undefined, min_spice: undefined, max_spice: undefined });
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
    const found = await search(turn, { ...attempt, max_price: price, limit: 20 });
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
  const why = intent.relative === "less_spicy" ? ` (spice ${best.spice_level} instead of ${old.spice_level})` : intent.relative === "cheaper" ? ` (${rupees(best.price)} instead of ${rupees(old.unit_price)})` : "";
  return `Swapped the ${old.name} for ${best.name}${why}. ${await preview(turn)}`;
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

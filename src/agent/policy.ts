import type { Wish } from "./understand";

/**
 * Ask or act? Each thing the user told us adds points, and two points is enough to pick a dish well.
 * A dish, cuisine, restaurant or spice level is worth 2. A price, time, meal or diet is worth 1.
 *
 *   "something nice"                      0  ask
 *   "order lunch"                         1  ask
 *   "jain food, gluten free"              2  act
 *   "something spicy under 300"           3  act
 *
 * A wrong guess costs little, because nothing is ordered without a yes. So the bar is low,
 * and once a question has been asked Genie acts on whatever it has instead of asking again.
 */
export const ENOUGH = 2;

export function clarity(w: Wish): number {
  const strong = [w.dish, w.items, w.group, w.exclude, w.unsold, w.mixed, w.cuisine, w.restaurant, w.light, w.minSpice, w.maxSpice].filter((v) => v !== undefined).length;
  const weak = [w.meal, w.maxTotal, w.maxEta, w.cheap, w.quick, w.statedDiet, w.statedAllergens].filter((v) => v !== undefined).length;
  return strong * 2 + weak;
}

export const shouldAsk = (w: Wish, alreadyAsked: boolean) => !alreadyAsked && clarity(w) < ENOUGH;

/** An answer to our question fills the gaps of the original request and wins where both say something. */
export const mergeWish = (earlier: Wish | undefined, now: Wish): Wish => ({ ...earlier, ...now });

import type { User } from "@/auth/users";
import { searchRestaurants, type SearchInput } from "./catalogue";
import { orderHistory } from "./orders";

type Slot = { until: number; title: string; searches: SearchInput[] };

/** What people tend to order through the day. Hours are India time. */
const SLOTS: Slot[] = [
  { until: 4, title: "Late-night cravings", searches: [{ cuisine: "Street Food" }, { cuisine: "Biryani" }, { cuisine: "Desserts" }] },
  { until: 11, title: "Good morning. Breakfast near you", searches: [{ query: "idli" }, { query: "dosa" }, { query: "paratha" }, { cuisine: "South Indian" }] },
  { until: 16, title: "Lunch near you", searches: [{ cuisine: "Biryani" }, { cuisine: "North Indian" }, { cuisine: "Healthy" }] },
  { until: 19, title: "Evening snacks near you", searches: [{ cuisine: "Street Food" }, { query: "medu vada" }, { cuisine: "Desserts" }] },
  { until: 24, title: "Dinner near you", searches: [{ cuisine: "North Indian" }, { cuisine: "Biryani" }, { cuisine: "South Indian" }] },
];

export const indiaHour = (now = new Date()) =>
  Number(new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", hourCycle: "h23" }).format(now));

/** Three dishes for this hour. They come from the same guarded search, so they always fit the user's diet and allergies. */
export async function suggestionsFor(user: User, hour = indiaHour()) {
  const slot = SLOTS.find((s) => hour < s.until)!;
  const [history, ...results] = await Promise.all([
    orderHistory(user, 1),
    ...[...slot.searches, {}].map((s) => searchRestaurants(user, { ...s, limit: 1 })),
  ]);
  const seen = new Set<string>();
  const dishes = results.flatMap((r) => {
    const place = r.restaurants[0];
    const dish = place?.matching_dishes[0];
    if (!place || !dish || seen.has(dish.id)) return [];
    seen.add(dish.id);
    return [{ dish_id: dish.id, name: dish.name, restaurant: place.name, price: dish.price, eta_minutes: dish.eta_minutes, veg_type: dish.veg_type }];
  });
  return { title: slot.title, dishes: dishes.slice(0, 3), usual: history.usual };
}
export type Suggestions = Awaited<ReturnType<typeof suggestionsFor>>;

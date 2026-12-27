import type { User } from "@/auth/users";
import type { Cart, Order, Preview } from "@/commerce/types";
import type { Diet } from "@/commerce/guardrails";
import type { Wish } from "./understand";

/** What Genie remembers between turns. Stored as JSON on the conversation row. */
export interface GenieState {
  /** What a plain "yes" would mean right now. */
  pending?:
    | { kind: "place"; confirmationId: string; second: boolean }
    | { kind: "offer"; dishId: string; name: string; quantity: number };
  /** Set after a clarifying question, holding what we knew when we asked. */
  asked?: Wish;
  /** Limits the user stated in this chat, on top of the profile. */
  diet?: Diet;
  avoid?: string[];
  /** Why the current dish was picked, for "why that one?". */
  why?: string;
  /** What the last swap took out, for "go back to the paneer". */
  swappedOut?: { dishId: string; quantity: number; putInId: string; otherRestaurant: boolean };
  /** Reply in Hinglish until the user switches back. */
  hinglish?: boolean;
}

export type GenieEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; id: number; name: string; args: Record<string, unknown> }
  | { type: "tool_end"; id: number; ok: boolean; summary: string; ms: number }
  | { type: "cart"; cart: Cart }
  | { type: "preview"; preview: Preview }
  | { type: "order"; order: Order }
  | { type: "profile"; user: User }
  | { type: "done"; stats: TurnStats }
  | { type: "error"; message: string };

export interface TurnStats {
  planner: "model" | "rules";
  model: string | null;
  tool_calls: number;
  ms: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

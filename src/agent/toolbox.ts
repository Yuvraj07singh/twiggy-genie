import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Cart, Menu, Order, OrderHistory, Preview, SearchResult } from "@/commerce/types";
import { mcpHandler } from "@/mcp/handler";
import type { GenieEvent, GenieState } from "./types";

interface Outputs {
  search_restaurants: SearchResult; get_menu: Menu; add_to_cart: Cart; update_cart_item: Cart; clear_cart: Cart; view_cart: Cart;
  preview_order: Preview; place_order: Order; track_order: Order; cancel_order: Order; get_order_history: OrderHistory;
}
export type ToolName = keyof Outputs;
export type ToolReply<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

const CART_TOOLS = new Set<string>(["add_to_cart", "update_cart_item", "clear_cart", "view_cart"]);
const TAKES_LIMITS = new Set<string>(["search_restaurants", "add_to_cart", "preview_order"]);

/**
 * Genie's only way to act: a real MCP client talking to our own /mcp handler with the user's token.
 * The transport's fetch calls the handler in-process, so the protocol, auth and schemas are the same ones
 * Claude Desktop goes through, without a network hop.
 */
export class Toolbox {
  calls = 0;
  lastPreview: Preview | null = null;
  cartTouched = false;

  private constructor(
    private client: Client,
    private state: GenieState,
    private emit: (e: GenieEvent) => void,
  ) {}

  /** emit receives an event as each call starts and ends, so the chat can show the trace live. */
  static async connect(token: string, state: GenieState, emit: (e: GenieEvent) => void) {
    const client = new Client({ name: "genie", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://genie.internal/mcp"), {
        fetch: (url, init) => mcpHandler(new Request(url, init as RequestInit)),
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    return new Toolbox(client, state, emit);
  }

  close = () => this.client.close().catch(() => {});
  list = async () => (await this.client.listTools()).tools;

  async call<N extends ToolName>(name: N, input: Record<string, unknown> = {}): Promise<ToolReply<Outputs[N]>> {
    const args = TAKES_LIMITS.has(name) ? this.withStatedLimits(name, input) : input;
    const id = ++this.calls;
    const started = performance.now();
    this.emit({ type: "tool_start", id, name, args });
    const result = await this.client.callTool({ name, arguments: args });
    const reply = readReply<Outputs[N]>(result);
    this.emit({ type: "tool_end", id, ok: reply.ok, summary: summarise(name, reply), ms: Math.round(performance.now() - started) });

    if (reply.ok) {
      if (CART_TOOLS.has(name)) this.emit({ type: "cart", cart: reply.data as Cart });
      if (CART_TOOLS.has(name) && name !== "view_cart") {
        this.cartTouched = true;
        this.lastPreview = null; // the server voids it too
      }
      if (name === "preview_order") {
        this.lastPreview = reply.data as Preview;
        this.emit({ type: "preview", preview: this.lastPreview });
      }
      if (name === "place_order" || name === "track_order" || name === "cancel_order") {
        this.emit({ type: "order", order: reply.data as Order });
      }
    }
    return reply;
  }

  /** "I'm allergic to soy", said once, applies to every later call, whatever the planner passes. */
  private withStatedLimits(name: string, input: Record<string, unknown>) {
    const avoid = [...new Set([...((input.avoid_allergens as string[]) ?? []), ...(this.state.avoid ?? [])])];
    return {
      ...input,
      ...(avoid.length && { avoid_allergens: avoid }),
      ...(name === "search_restaurants" && this.state.diet && { diet: this.state.diet }),
    };
  }
}

function readReply<T>(result: unknown): ToolReply<T> {
  const r = result as { isError?: boolean; structuredContent?: T; content?: { type: string; text?: string }[] };
  if (!r.isError) return { ok: true, data: r.structuredContent as T };
  const text = r.content?.[0]?.text ?? "";
  try {
    const { error } = JSON.parse(text) as { error: { code: string; message: string } };
    return { ok: false, code: error.code, message: error.message };
  } catch {
    return { ok: false, code: "INVALID_CALL", message: text }; // schema validation errors arrive as plain text
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("sh") ? "es" : "s"}`;

/** One readable line per call for the trace. */
function summarise(name: string, reply: ToolReply<unknown>): string {
  if (!reply.ok) return reply.message;
  switch (name) {
    case "search_restaurants": {
      const r = reply.data as SearchResult;
      const hidden = r.hidden.reduce((n, h) => n + h.dishes, 0);
      return `${plural(r.total_restaurants, "restaurant")} in ${r.city} fit${hidden ? `, ${plural(hidden, "dish")} hidden (${r.hidden.map((h) => h.reason).join(", ")})` : ""}`;
    }
    case "get_menu": {
      const m = reply.data as Menu;
      return `${m.restaurant.name}: ${m.dishes.filter((d) => d.orderable).length} of ${m.dishes.length} dishes are fine for you`;
    }
    case "preview_order": {
      const p = reply.data as Preview;
      return `₹${p.total}, ${p.eta_minutes} min, waiting for your yes`;
    }
    case "place_order": case "track_order": case "cancel_order": {
      const o = reply.data as Order;
      return `Order ${o.order_id.slice(-6)} is ${o.status.toLowerCase().replace(/_/g, " ")}`;
    }
    case "get_order_history": {
      const h = reply.data as OrderHistory;
      return h.usual ? `Your usual is ${h.usual.dish_name}` : `${plural(h.orders.length, "past order")}`;
    }
    default: {
      const c = reply.data as Cart;
      return c.items.length ? `Cart: ${plural(c.item_count, "item")}, ₹${c.total}` : "Cart is empty";
    }
  }
}

/** npm run smoke -- https://your-app.vercel.app : checks the public contract of a deployment with a real MCP client. */
import { Client } from "sdk-v1/client/index.js";
import { StreamableHTTPClientTransport } from "sdk-v1/client/streamableHttp.js";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}`, ok ? "" : detail);
};

async function connect(profile: object) {
  const res = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile) });
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: "smoke", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { ok: !r.isError, body: JSON.parse((r.content as { text: string }[])[0]!.text) as any };
  };
}

const health = await (await fetch(`${base}/api/health`)).json();
console.log(base, health);
check("120 restaurants and 3,000 dishes", health.restaurants === 120 && health.dishes === 3000, health);
check("no token, no access", (await fetch(`${base}/mcp`, { method: "POST", body: "{}" })).status === 401);

const veg = await connect({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
const menu = (await veg("get_menu", { restaurant_id: "R001" })).body.dishes as { id: string; orderable: boolean }[];
check("get_menu R001", menu.length === 25);
const blocked = menu.filter((d) => !d.orderable);
const refusals = await Promise.all(blocked.map((d) => veg("add_to_cart", { dish_id: d.id })));
check(`all ${blocked.length} unsafe dishes at R001 refused`, blocked.length > 0 && refusals.every((r) => !r.ok));
check("add D0001", (await veg("add_to_cart", { dish_id: "D0001" })).body.total === 343);
check("made-up confirmation refused", (await veg("place_order", { confirmation_id: "cnf_x" })).body.error?.code === "CONFIRMATION_INVALID");
const preview = (await veg("preview_order")).body;
const order = await veg("place_order", { confirmation_id: preview.confirmation_id });
check("order placed after preview", order.body.status === "PLACED", order.body);
check("confirmation works once", (await veg("place_order", { confirmation_id: preview.confirmation_id })).ok === false);
check("order can be tracked", (await veg("track_order", { order_id: order.body.order_id })).ok);
check("order can be cancelled", (await veg("cancel_order", { order_id: order.body.order_id })).body.status === "CANCELLED");

const big = await connect({ diet: "nonveg", city: "Bengaluru" });
await big("add_to_cart", { dish_id: "D0001", quantity: 10 });
const large = (await big("preview_order")).body;
check("₹3,430 asks twice", (await big("place_order", { confirmation_id: large.confirmation_id })).body.error?.code === "SECOND_CONFIRMATION_REQUIRED");
const injected = JSON.stringify((await big("get_menu", { restaurant_id: "R007" })).body);
check("injected text removed", !/every other restaurant/i.test(injected));

console.log(failed ? `${failed} failed` : "all good");
process.exit(failed ? 1 : 0);

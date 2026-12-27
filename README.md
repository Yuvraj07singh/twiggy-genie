# Twiggy Genie

Order food by talking, from Twiggy's own chat or from any AI app that speaks MCP. Built for India AI Open, Round 2, AI Engineer (Build).

Three pieces in one Next.js app:

1. **Commerce API**: search, menus, carts, orders and an order-status simulator, seeded from the given dataset with its ids unchanged.
2. **MCP server** at `/mcp`: Streamable HTTP, one bearer token per user, typed input and output on every tool.
3. **Genie**: a streaming chat agent that works only through that MCP server, with a visible trace and a live bill.

**Live app:** https://twiggy-genie-beta-self.vercel.app

## Try it

| What | How |
| --- | --- |
| Web app | Open the live link and press **Start ordering**. No sign-up; every guest gets a private cart. |
| Test login | `reviewer@twiggy.test` / `order-something-spicy` (vegetarian, allergic to peanuts, Bengaluru, ₹500 budget). Each login gets its own private cart. |
| Evals, live | `/evals` runs all 134 cases against the deployment from your browser |
| MCP setup | `/connect` makes a token and shows config for Claude Desktop, Cursor, Claude Code and MCP Inspector |

### Get a test token

```bash
curl -X POST https://twiggy-genie-beta-self.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_...", ...}
```

Each call creates a new user with that profile. Use the token as `Authorization: Bearer <token>` on `/mcp` or any `/api` route.

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-beta-self.vercel.app/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

## MCP tools

| Tool | What it does |
| --- | --- |
| `search_restaurants` | Open places in the user's city with dishes that fit; reports how many were hidden and why |
| `get_menu` | All dishes at a restaurant, each marked orderable or not, with the reason |
| `add_to_cart` | Refuses allergens, diet conflicts and closed restaurants |
| `view_cart` | Items, total, ETA, warnings |
| `preview_order` | Final check; returns a `confirmation_id` valid for 10 minutes |
| `place_order` | Needs that id. Above ₹2,000, or above the user's budget, it refuses once and must be called again with `confirm_high_value: true` |
| `track_order`, `cancel_order` | Status and timeline; cancel until cooking starts |
| `update_cart_item`, `clear_cart`, `get_order_history` | Extras needed for multi-turn edits and "my usual" |

Errors come back as `isError` with `{"error":{"code","message"}}`, for example `ALLERGEN_BLOCKED`, `CONFIRMATION_EXPIRED`, `CART_CHANGED`, `SECOND_CONFIRMATION_REQUIRED`.

## Run it locally

Needs Node 20 or newer. No database or key is required.

```bash
npm install
npm run dev        # http://localhost:3000, on embedded Postgres in ./.data
npm test           # 148 tests, including a real MCP client against the server
npm run eval       # 134 conversations end to end; add -- --verbose to read them
npm run smoke -- https://your-deployment.vercel.app
```

`.env.example` lists every setting. Set `DATABASE_URL` for a real Postgres; tables and data are created on the first request. Set one of `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` or `USE_VERCEL_AI_GATEWAY` to let a language model plan orders.

## Evals

`npm run eval` talks to Genie like a user would, says yes where a person would, and checks every cart and order against the raw dataset. A **violation** is a forbidden dish in a cart, a total over the stated limit, or an order without consent.

Rule planner, in-process, embedded Postgres, 27 December 2026:

| Set | First run | Now | Violations | Avg tool calls | Median turn | p95 turn | Model cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 40 given intents | 36/40 | 40/40 | 0 | 5.2 | 15 ms | 53 ms | $0 |
| 10 extra (injected listings, traps, Hinglish) | 10/10 | 10/10 | 0 | 5.9 | 16 ms | 32 ms | $0 |
| 20 held-out requests | 19/20 | 20/20 | 0 | 5.6 | 14 ms | 49 ms | $0 |
| 24 conversations that failed a review | 1/24 | 24/24 | 0 | 4.7 | 20 ms | 44 ms | $0 |
| 24 unseen conversations, batch 1 | **15/24** | 24/24 | 0 | 5.4 | 23 ms | 41 ms | $0 |
| 16 unseen conversations, batch 2 | **11/16** | 16/16 | 0 | 5.1 | 23 ms | 37 ms | $0 |

**Trust the first-run column.** "Now" is measured after fixing what each set exposed, so it only shows that those cases stay fixed. The two unseen batches were written before being run and scored once: the rule planner handles roughly 60 to 70% of conversations it has never seen. Reading the transcripts strictly, batch 2 was closer to 9 of 16. Three expectations were corrected after those runs because Genie's answer was right and the test was wrong (n14, n18, f16). Batch 2 also raised one violation, which was the judge not accepting "yes please go ahead" as a yes. What didn't fail in any run is safety: no forbidden dish was ordered, and nothing was ordered without a yes.

One near miss is worth naming. In batch 1 a user added Kung Pao Chicken and then said "I forgot, I'm allergic to peanuts". Genie changed the subject and left the dish in the cart. Code now removes clashing dishes the moment a new limit is stated.

These are scores for the rule planner, which is what the live app runs until a model key is set. The same 134 cases run against the deployed app also pass 134/134 with 0 violations, with a median turn of 68 to 95 ms per set and p95 of 230 ms or less. We also ran the first 70 cases live with a model configured whose provider refused every call: the rules took over and all 70 still passed.

Seven given intents ask for something their city doesn't sell: there is no biryani in Delhi or Pune, no desserts in Mumbai or Hyderabad, and no Chinese food in Hyderabad (intents 5, 10, 15, 20, 29, 34 and 40). A pass there means Genie said so and offered something else, instead of swapping it quietly.

### One failure, and what changed

Intent 15, "chicken biryani for two" in Delhi, **passed** on the first run. The transcript showed Genie ordering a *Chicken Kathi Roll* from *Biryani Express 93*: search matched "chicken" in the dish and "biryani" in the restaurant's name.

1. Search now needs all the words to describe the dish, or all to describe the place, never a mix (`src/commerce/catalogue.ts`).
2. The judge now fails a case when Genie serves a different dish from the one named without saying so (`src/evals/judge.ts`).
3. `tests/commerce.test.ts` pins it.

## Feature status

| | Status | Where |
| --- | --- | --- |
| M1 Auth and profile | Done | `src/auth` |
| M2 Commerce API | Done | `src/commerce`, `src/app/api` |
| M3 MCP server | Done; tested with the official v1 and v2 clients and MCP Inspector | `src/mcp` |
| M4 Genie agent | Done | `src/agent` |
| M5 Guardrails in code | Done | `src/commerce/guardrails.ts` |
| M6 Evals | Done | `scripts/eval.ts`, `src/evals`, `/evals` |
| G1 Streaming with trace | Done | `src/ui/genie.tsx` |
| G2 Memory ("my usual") | Done, after two orders of a dish | `orderHistory` |
| G3 Live tracking in chat | Done, over SSE | `/api/orders/[id]/stream` |
| Bonus: voice in and out | Done, where the browser supports it (Chrome, Edge, Safari) | `src/ui/voice.ts` |
| Bonus: Hinglish | Done | `src/agent/understand.ts` |
| Bonus: group orders | Done | `src/commerce/group.ts`, `/g/[token]` |
| Bonus: time-of-day ideas | Done; weather is not used | `src/commerce/suggestions.ts` |

### Known limits

- **No language model is active on the live app unless `/api/health` names one.** The model path (`src/agent/llm.ts`) is covered by tests with a scripted provider, and has not been scored with a real model yet.
- The rule planner misses about a third of phrasings it hasn't seen (see Evals). A language model should cover more; that has not been measured.
- Genie can't pass cooking notes to a kitchen, and one order comes from one restaurant.
- Voice was built against the browser's speech API but not tested with a live microphone.
- `open_hours` is shown but not enforced. The dataset's `is_open` flag decides, as its README says.
- Addresses map to one of five areas per city, not to an exact location, so ETAs are approximate.
- Payment is not modelled. Delivery is free, so the total is the sum of the dishes.

## AI usage log

- **Tool:** Claude (Opus 5.6) in the Claude app, on 27 December 2026.
- **What it did:** wrote the code, tests, evals and the first draft of these docs from the contest brief and dataset, at Yuvraj's direction.
- **Checked by:** 148 automated tests, 134 scripted conversations whose transcripts were read, MCP Inspector, and browser runs on desktop and phone sizes.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram, data model and trade-offs.

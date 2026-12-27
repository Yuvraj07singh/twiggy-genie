# Architecture

```mermaid
flowchart LR
  subgraph Clients
    Web[Genie web app]
    Ext[Claude Desktop, Cursor, any MCP app]
    Friend[Friend with a group link]
  end
  subgraph App[Next.js on Vercel]
    Chat["/api/chat (SSE)"]
    subgraph Agent
      U[understand.ts: what was said] --> P{policy.ts: ask or act?}
      P --> L[Language model, optional]
      P --> R[Rule planner]
      L --> T[Toolbox: MCP client]
      R --> T
    end
    MCP["/mcp (bearer token)"]
    REST["/api/*"]
    Core["Commerce core + guardrails.ts"]
  end
  DB[(Postgres)]
  Web --> Chat --> U
  T -- MCP, in-process --> MCP
  Ext -- MCP over HTTP --> MCP
  Web --> REST
  Friend --> REST
  MCP --> Core
  REST --> Core
  Core --> DB
```

There is one path to an order. The web agent, outside AI apps, the REST API and friends' links all end in the same functions in `src/commerce`, and those call `guardrails.ts`. A caller can be wrong, or hostile, and still can't get past them.

## Placing an order

```mermaid
sequenceDiagram
  participant C as Agent (any)
  participant S as Server
  C->>S: preview_order
  S->>S: check diet, allergens, open, area; lock the cart version
  S-->>C: confirmation_id (10 min), total, address
  Note over C: show it to the user, wait for yes
  C->>S: place_order(confirmation_id)
  S->>S: same user? unused? unexpired? cart unchanged? run every check again
  alt above ₹2,000 or above budget, first time
    S-->>C: SECOND_CONFIRMATION_REQUIRED (nothing ordered)
    Note over C: ask again
    C->>S: place_order(confirmation_id, confirm_high_value)
  end
  S-->>C: order PLACED
```

**Why the confirmation id lives in code.** A prompt can say "always ask first", but a model can forget, be talked out of it, or read "pre-approved" in a menu. The id is proof that a preview of exactly this cart was produced for this user minutes ago. It is random, stored with the cart's version, and spent in the same transaction that creates the order. `orders.confirmation_id` is also `UNIQUE`, so two racing calls give one order.

What it cannot prove is that an outside AI app really asked its user. We only control that in Genie, where the model is never given `place_order` at all: code calls it, after `isYes()` recognises the reply.

## How Genie decides to ask or act

`policy.ts` scores what the user told us. A dish, cuisine, restaurant or spice level is worth 2; a price, time, meal or diet is worth 1. At 2 or more Genie acts, otherwise it asks one question. After one question it acts, using the answer plus the first message. If a message scores 0 and has words Genie doesn't know, it says it didn't follow instead of guessing.

The bar is low because acting is cheap: it only fills a cart that still needs a yes.

## Guardrails

| Risk | What stops it |
| --- | --- |
| Allergen or diet conflict | `blockReason()` at search, add, preview and placement. A chat can add limits to the profile, never remove them (`tighten()`). An allergy mentioned after the dish was added takes the dish out at once (`applyNewLimits()`) |
| Allergen we don't track, such as mustard | Kept, matched against dish names, and shown as a warning. Never dropped silently |
| Expensive mistake | A second confirmation above ₹2,000 or the user's budget. The flag alone doesn't work on the first call |
| Instructions inside listings | `quarantine()` removes them before any text leaves the commerce layer. Even if one got through, no tool accepts an address (a user can move the delivery area in chat, but only code does it, from their own words), and ordering needs the id and a yes |
| One user reaching another's data | Every query filters by the `user_id` behind the token |

## Data model

- `restaurants`, `dishes`: the dataset, ids unchanged.
- `users`: login, address with map point, diet, allergens, budget. `auth_tokens`: SHA-256 of each session and MCP token.
- `carts` (one per user, with a `version`), `cart_items`.
- `confirmations`: cart version, total, expiry, when asked twice, when used.
- `orders`, `order_items`: names and prices copied at purchase.
- `conversations`, `messages`: chat history, and what a "yes" would currently mean.
- `group_links`, `rate_limits`.

Passwords use scrypt with a random salt. Cookies are `HttpOnly`, `Secure` and `SameSite=Lax`.

## Trade-offs

**Order status is computed, not stored.** Serverless functions can't run a background worker, so `timelineOf()` works out the status from the time since placing. It survives restarts and can't drift. The cost: a restaurant can't change the status by hand. With real restaurants this becomes stored events and a queue.

**Rules first, model second.** Yes, no, tracking, cancelling, address and quantity changes never go to a model: they are exact, instant and free in code. A model plans open requests when one is configured. If it fails, the rules take over, so the app doesn't depend on a third party's free tier.

**Genie uses MCP, in-process.** The Toolbox is a real MCP client whose transport calls the route handler directly. It exercises the same auth and schemas as Claude Desktop without a network hop. The cost is some JSON overhead per call.

**ETA is an estimate.** Prep time plus straight-line distance × 1.3 at 25 km/h, minimum 3 minutes. A routing API would be better, but adds a key and a point of failure.

**`is_open` decides, not `open_hours`.** The dataset README makes `is_open` the rule. Enforcing hours as well would close nearly every restaurant overnight.

**The budget also asks twice.** The brief requires a second ask above ₹2,000. We apply it to the user's own budget too, which costs one extra yes on some small orders.

**Search filters in TypeScript.** SQL narrows to one city (at most about 600 dishes) and the rest runs in code, so the safety rule exists once. With a large catalogue, price and allergen filters would move into SQL.

## What we'd do next

OAuth for MCP clients that expect it, exact addresses through geocoding, real payment with the total locked at preview, and a larger held-out eval set written by other people.

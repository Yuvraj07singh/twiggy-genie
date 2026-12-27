/**
 * The whole data model. Applied automatically (see client.ts), so a fresh database needs no manual step.
 *
 * Ownership rule: every table holding user data has a user_id, and every query on it filters by user_id.
 */
export const SCHEMA_VERSION = "1";

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text NOT NULL);

-- Catalogue (seeded from the dataset, ids unchanged)
CREATE TABLE IF NOT EXISTS restaurants (
  id text PRIMARY KEY,
  name text NOT NULL,
  city text NOT NULL,
  cuisine text NOT NULL,
  description text NOT NULL,               -- untrusted text: never returned raw, see guardrails.ts
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  rating real NOT NULL,
  open_hours text NOT NULL,
  is_open boolean NOT NULL,
  price_band int NOT NULL
);
CREATE INDEX IF NOT EXISTS restaurants_city ON restaurants (city, is_open);

CREATE TABLE IF NOT EXISTS dishes (
  id text PRIMARY KEY,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly boolean NOT NULL,
  spice_level int NOT NULL,
  allergens text[] NOT NULL,
  price int NOT NULL,
  prep_minutes int NOT NULL,
  rating real NOT NULL
);
CREATE INDEX IF NOT EXISTS dishes_restaurant ON dishes (restaurant_id);

-- People
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('member','demo','eval')),
  email text UNIQUE,
  password_hash text,
  name text NOT NULL,
  city text NOT NULL,
  area text NOT NULL,
  address text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  diet text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens text[] NOT NULL DEFAULT '{}',
  budget int CHECK (budget IS NULL OR budget > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One table for browser sessions and MCP bearer tokens. Only the SHA-256 of a token is stored.
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('session','mcp','eval')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_tokens_user ON auth_tokens (user_id);

-- One cart per user. "version" changes on every edit, which is what voids an old confirmation id.
CREATE TABLE IF NOT EXISTS carts (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text REFERENCES restaurants(id),
  version int NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id text NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id),
  quantity int NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  added_by text,                           -- set when a friend adds through a group link
  position bigserial,
  PRIMARY KEY (user_id, dish_id)
);

-- Issued by preview_order, spent by place_order.
CREATE TABLE IF NOT EXISTS confirmations (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_version int NOT NULL,
  total int NOT NULL,
  second_reason text,                      -- not null: this order must be confirmed twice
  challenged_at timestamptz,               -- when place_order asked the second time
  used_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS confirmations_user ON confirmations (user_id);

CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  confirmation_id text NOT NULL UNIQUE REFERENCES confirmations(id),  -- one confirmation, one order
  total int NOT NULL,
  address text NOT NULL,
  prep_minutes int NOT NULL,
  travel_minutes int NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz
);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, placed_at DESC);
CREATE TABLE IF NOT EXISTS order_items (
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id),
  name text NOT NULL,
  unit_price int NOT NULL,
  quantity int NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);

-- Genie
CREATE TABLE IF NOT EXISTS conversations (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS messages (
  id bigserial PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id, id);

CREATE TABLE IF NOT EXISTS group_links (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key text NOT NULL,
  bucket bigint NOT NULL,
  hits int NOT NULL,
  PRIMARY KEY (key, bucket)
);
`;

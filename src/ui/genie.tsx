"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TurnStats } from "@/agent/types";
import type { User } from "@/auth/users";
import type { Suggestions } from "@/commerce/suggestions";
import type { Cart, Order, Preview } from "@/commerce/types";
import { Bill } from "./bill";
import { api, chatStream, rupees, words } from "./client";
import { VegMark, Wordmark } from "./marks";
import { ProfileDialog } from "./profile-dialog";
import { useVoice } from "./voice";

interface ToolLine { id: number; name: string; args: Record<string, unknown>; ok?: boolean; summary?: string; ms?: number }
type Entry =
  | { kind: "user"; text: string }
  | { kind: "genie"; text: string; tools: ToolLine[]; stats?: TurnStats; failed?: boolean }
  | { kind: "status"; text: string };

const STATUS_TEXT: Partial<Record<Order["status"], string>> = {
  ACCEPTED: "accepted your order", PREPARING: "started cooking", OUT_FOR_DELIVERY: "handed your food to the rider", DELIVERED: "delivered your food. Enjoy!",
};

export function Genie({ user: initialUser }: { user: User }) {
  const [user, setUser] = useState(initialUser);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  const [editing, setEditing] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const conversation = useRef<string | undefined>(undefined);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const refreshCart = useCallback(async () => {
    const fresh = await api<Cart>("/api/cart").catch(() => null);
    if (!fresh) return;
    setCart((old) => {
      // Someone with a group link changed the cart, so the preview on screen no longer matches it.
      if (old && JSON.stringify(old.items) !== JSON.stringify(fresh.items)) setPreview(null);
      return fresh;
    });
  }, []);

  useEffect(() => {
    void refreshCart();
    api<Suggestions>("/api/suggestions").then(setIdeas, () => {});
  }, [refreshCart, user]);

  // Picks up dishes friends add through a group link.
  useEffect(() => {
    const timer = setInterval(() => { if (!busy && document.visibilityState === "visible" && cart?.items.length) void refreshCart(); }, 5000);
    return () => clearInterval(timer);
  }, [busy, cart, refreshCart]);

  // A refresh reopens the chat, and the last order if it is still on its way.
  useEffect(() => {
    api<{ id: string | null; messages: { role: "user" | "assistant"; content: string }[] }>("/api/conversation").then(({ id, messages }) => {
      if (!id || !messages.length) return;
      conversation.current = id;
      setEntries((now) => (now.length ? now : messages.map((m) => (m.role === "user" ? { kind: "user", text: m.content } : { kind: "genie", text: m.content, tools: [] }))));
    }, () => {});
    api<{ orders: Order[] }>("/api/orders").then(({ orders }) => {
      const last = orders[0];
      if (last && last.status !== "DELIVERED" && last.status !== "CANCELLED") setOrder((now) => now ?? last);
    }, () => {});
  }, []);

  useEffect(() => { end.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [entries]);

  // Live tracking: the server pushes each status change into the chat.
  const orderId = order?.order_id;
  const finished = order?.status === "DELIVERED" || order?.status === "CANCELLED";
  useEffect(() => {
    if (!orderId || finished) return;
    const source = new EventSource(`/api/orders/${orderId}/stream`);
    source.onmessage = (e) => {
      const { order: next } = JSON.parse(e.data) as { order: Order };
      setOrder((old) => {
        const text = STATUS_TEXT[next.status];
        if (old && old.status !== next.status && text) setEntries((all) => [...all, { kind: "status", text: `${next.restaurant.name} ${text}` }]);
        return next;
      });
    };
    return () => source.close();
  }, [orderId, finished]);

  const say = useCallback(async (text: string, spoken = false) => {
    const message = text.trim();
    if (!message || busy) return;
    setDraft("");
    setBusy(true);
    setEntries((all) => [...all, { kind: "user", text: message }, { kind: "genie", text: "", tools: [] }]);
    const update = (fn: (e: Extract<Entry, { kind: "genie" }>) => Entry) =>
      setEntries((all) => { const i = all.findLastIndex((e) => e.kind === "genie"); return all.map((e, n) => (n === i && e.kind === "genie" ? fn(e) : e)); });
    let full = "";
    try {
      for await (const e of chatStream(message, conversation.current)) {
        switch (e.type) {
          case "conversation": conversation.current = e.id; break;
          case "text": full += e.delta; update((g) => ({ ...g, text: g.text + e.delta })); break;
          case "tool_start": update((g) => ({ ...g, tools: [...g.tools, { id: e.id, name: e.name, args: e.args }] })); break;
          case "tool_end": update((g) => ({ ...g, tools: g.tools.map((t) => (t.id === e.id ? { ...t, ...e } : t)) })); break;
          case "cart": setCart(e.cart); setPreview(null); break;
          case "preview": setPreview(e.preview); break;
          case "order": setOrder(e.order); setPreview(null); void refreshCart(); break;
          case "profile": setUser(e.user); break;
          case "done": update((g) => ({ ...g, stats: e.stats })); break;
          case "error": update((g) => ({ ...g, text: e.message, failed: true })); break;
        }
      }
      if (spoken) voiceRef.current?.speak(full);
    } catch (e) {
      update((g) => ({ ...g, text: (e as Error).message, failed: true }));
    } finally {
      setBusy(false);
      input.current?.focus({ preventScroll: true });
    }
  }, [busy, refreshCart]);

  const voice = useVoice((heard) => void say(heard, true), setDraft);
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  function newChat() {
    conversation.current = undefined;
    setEntries([]);
    setPreview(null);
  }

  async function logOut() {
    await api("/api/auth/logout", { method: "POST" });
    window.location.assign("/");
  }

  const billTotal = cart?.items.length ? `${cart.item_count} item${cart.item_count > 1 ? "s" : ""}, ${rupees(cart.total)}` : order ? words(order.status.toLowerCase()) : "Empty";

  return (
    <div className="app">
      <header className="rail">
        <Wordmark />
        <nav>
          <a href="/connect">Connect an AI app</a>
          <a href="/evals">Evals</a>
          <button type="button" onClick={() => setEditing(true)} className="who">{user.area}, {user.diet}{user.allergens.length ? `, no ${user.allergens.map(words).join(", ")}` : ""}</button>
          {entries.length > 0 && <button type="button" onClick={newChat} disabled={busy}>New chat</button>}
          <button type="button" onClick={logOut}>Log out</button>
        </nav>
      </header>

      <main className="talk">
        <div className="log" role="log" aria-live="polite" aria-busy={busy}>
          {entries.length === 0 && <Opening ideas={ideas} onPick={(t) => void say(t)} />}
          {entries.map((e, i) =>
            e.kind === "user" ? <p key={i} className="user">{e.text}</p>
              : e.kind === "status" ? <p key={i} className="status">{e.text}</p>
                : (
                  <div key={i} className="genie" data-failed={e.failed}>
                    {e.tools.length > 0 && <Trace tools={e.tools} stats={e.stats} />}
                    {e.text ? <p>{e.text}</p> : <p className="thinking" aria-label="Genie is thinking"><i /><i /><i /></p>}
                  </div>
                ))}
          <div ref={end} />
        </div>

        <form className="composer" onSubmit={(e) => { e.preventDefault(); void say(draft); }}>
          {voice.problem && <p className="fine" role="alert">{voice.problem}</p>}
          <div className="composer-row">
            <input ref={input} value={draft} maxLength={500} autoFocus aria-label="Message Genie" placeholder={voice.listening ? "Listening" : "Something spicy under ₹300"} onChange={(e) => setDraft(e.target.value)} />
            {voice.supported && (
              <>
                <button type="button" className="lang" onClick={voice.switchLang} aria-label={`Speaking ${voice.lang === "en-IN" ? "English" : "Hindi"}. Switch language`}>{voice.lang === "en-IN" ? "EN" : "हिं"}</button>
                <button type="button" className="mic" aria-pressed={voice.listening} aria-label={voice.listening ? "Stop listening" : "Speak your order"} onClick={voice.listen}>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
                </button>
              </>
            )}
            <button className="send" disabled={busy || !draft.trim()}>Send</button>
          </div>
        </form>
      </main>

      <aside className="hook" data-open={billOpen}>
        <button type="button" className="bill-toggle" aria-expanded={billOpen} onClick={() => setBillOpen(!billOpen)}><span>{billOpen ? "Hide bill" : "Your bill"}</span><b>{billTotal}</b></button>
        <div className="hook-body">
          <Bill cart={cart} preview={preview} order={order} busy={busy} onCart={(c) => { setCart(c); setPreview(null); }} onSay={(t) => { setBillOpen(false); void say(t); }} />
        </div>
      </aside>

      {editing && <ProfileDialog user={user} onClose={() => setEditing(false)} onSaved={(u) => { setUser(u); setPreview(null); setEditing(false); }} />}
    </div>
  );
}

function Opening({ ideas, onPick }: { ideas: Suggestions | null; onPick: (text: string) => void }) {
  return (
    <div className="opening">
      <h1>{ideas?.title ?? "What are you in the mood for?"}</h1>
      <ul className="ideas">
        {ideas?.usual && <li><button type="button" onClick={() => onPick("my usual")}><span>Your usual: {ideas.usual.dish_name}</span><small>{ideas.usual.restaurant_name}</small></button></li>}
        {ideas?.dishes.map((d) => (
          <li key={d.dish_id}>
            <button type="button" onClick={() => onPick(`${d.name} from ${d.restaurant}`)}>
              <VegMark type={d.veg_type} /><span>{d.name}</span><small>{d.restaurant}, {rupees(d.price)}, {d.eta_minutes} min</small>
            </button>
          </li>
        ))}
      </ul>
      <p className="fine">Or ask in your own words, in English or Hinglish.</p>
    </div>
  );
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searched", get_menu: "Read the menu", add_to_cart: "Added to cart", update_cart_item: "Changed the cart", clear_cart: "Emptied the cart",
  view_cart: "Checked the cart", preview_order: "Previewed the order", place_order: "Placed the order", track_order: "Checked the order", cancel_order: "Cancelled", get_order_history: "Looked at past orders",
};

/** What Genie did, one readable line per MCP call. Open a line to see the exact arguments. */
function Trace({ tools, stats }: { tools: ToolLine[]; stats?: TurnStats }) {
  return (
    <details className="trace" open>
      <summary>{stats ? `${stats.tool_calls} step${stats.tool_calls === 1 ? "" : "s"} in ${stats.ms < 1000 ? `${stats.ms} ms` : `${(stats.ms / 1000).toFixed(1)} s`}${stats.model ? `, ${stats.model}` : ""}` : "Working"}</summary>
      <ol>
        {tools.map((t) => (
          <li key={t.id} data-ok={t.ok ?? "running"}>
            <details>
              <summary><b>{t.ok === false ? "Refused" : TOOL_LABELS[t.name] ?? t.name}</b> {t.summary ?? ""}</summary>
              <pre>{t.name}({JSON.stringify(t.args)}){t.ms !== undefined && `  ${t.ms} ms`}</pre>
            </details>
          </li>
        ))}
      </ol>
    </details>
  );
}

"use client";
import { useState } from "react";
import type { Cart, Order, Preview } from "@/commerce/types";
import { api, rupees, words } from "./client";
import { VegMark } from "./marks";

interface Props {
  cart: Cart | null;
  /** Set while Genie is waiting for a yes on exactly this cart. */
  preview: Preview | null;
  order: Order | null;
  busy: boolean;
  onCart: (c: Cart) => void;
  onSay: (text: string) => void;
}

const STEPS = [["PLACED", "Placed"], ["ACCEPTED", "Accepted"], ["PREPARING", "Cooking"], ["OUT_FOR_DELIVERY", "On its way"], ["DELIVERED", "Delivered"]] as const;
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/** The live cart, drawn as the paper bill a restaurant would hand you. */
export function Bill({ cart, preview, order, busy, onCart, onSay }: Props) {
  if (cart?.items.length) return <CartBill {...{ cart, preview, busy, onCart, onSay }} />;
  if (order) return <OrderBill order={order} busy={busy} onSay={onSay} />;
  return (
    <div className="paper bill bill-empty">
      <p className="bill-head">Your bill</p>
      <p>Nothing on it yet. Tell Genie what you'd like and it shows up here.</p>
    </div>
  );
}

function CartBill({ cart, preview, busy, onCart, onSay }: Omit<Props, "order" | "cart"> & { cart: Cart }) {
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);

  async function setQuantity(dish_id: string, quantity: number) {
    setError("");
    try {
      onCart(await api<Cart>("/api/cart", { method: "PATCH", body: { dish_id, quantity } }));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function share() {
    setError("");
    try {
      const { token } = await api<{ token: string }>("/api/group", { method: "POST" });
      const url = `${window.location.origin}/g/${token}`;
      setLink(url);
      await navigator.clipboard.writeText(url).then(() => setCopied(true), () => setCopied(false));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="paper bill">
      <p className="bill-head">{cart.restaurant!.name}</p>
      <ul className="lines">
        {cart.items.map((i) => (
          <li key={i.dish_id}>
            <VegMark type={i.veg_type} />
            <span className="line-name">{i.name}{i.added_by && <small>added by {i.added_by}</small>}</span>
            <span className="stepper">
              <button type="button" aria-label={`One less ${i.name}`} disabled={busy} onClick={() => setQuantity(i.dish_id, i.quantity - 1)}>−</button>
              <b aria-label="Quantity">{i.quantity}</b>
              <button type="button" aria-label={`One more ${i.name}`} disabled={busy || i.quantity >= 50} onClick={() => setQuantity(i.dish_id, i.quantity + 1)}>+</button>
            </span>
            <span className="line-total">{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <dl className="totals">
        <div><dt>Delivery</dt><dd>free</dd></div>
        <div className="grand"><dt>Total</dt><dd>{rupees(cart.total)}</dd></div>
        <div><dt>Arrives in</dt><dd>{cart.eta_minutes} min</dd></div>
      </dl>
      {cart.over_budget && <p className="note">{rupees(cart.total - cart.budget!)} over your {rupees(cart.budget!)} budget. Genie will check twice.</p>}
      {cart.warnings.map((w) => <p className="note" key={w}>{w}</p>)}
      {preview
        ? <button className="ink-button" disabled={busy} onClick={() => onSay("yes")}>Yes, order it</button>
        : <button className="ink-button" disabled={busy} onClick={() => onSay("show my cart")}>Review order</button>}
      <button type="button" className="text-button" onClick={share}>{copied ? "Link copied" : "Let friends add to this"}</button>
      {link && <input className="share-link" readOnly value={link} aria-label="Group order link" onFocus={(e) => e.target.select()} />}
      {error && <p className="note" role="alert">{error}</p>}
    </div>
  );
}

function OrderBill({ order, busy, onSay }: { order: Order; busy: boolean; onSay: (t: string) => void }) {
  const cancelled = order.status === "CANCELLED";
  const times = new Map(order.timeline.map((t) => [t.status, t.at]));
  return (
    <div className="paper bill">
      <p className="bill-head">{order.restaurant.name}</p>
      <ul className="lines lines-static">
        {order.items.map((i) => <li key={i.dish_id}><span className="line-name">{i.quantity} × {i.name}</span><span className="line-total">{rupees(i.unit_price * i.quantity)}</span></li>)}
      </ul>
      <dl className="totals"><div className="grand"><dt>Total</dt><dd>{rupees(order.total)}</dd></div></dl>
      {!cancelled && (
        <ol className="steps" aria-label="Order progress">
          {STEPS.map(([status, label]) => (
            <li key={status} data-done={times.has(status)} aria-current={order.status === status ? "step" : undefined}>
              <span>{label}</span><time>{times.has(status) ? clock(times.get(status)!) : ""}</time>
            </li>
          ))}
        </ol>
      )}
      <p className="fine">To {order.deliver_to}. Order {order.order_id.slice(-6)}, {words(order.status.toLowerCase())}.</p>
      <span key={order.order_id + cancelled} className={`stamp ${cancelled ? "stamp-red" : ""}`} aria-hidden>{cancelled ? "Cancelled" : order.status === "DELIVERED" ? "Delivered" : "Ordered"}</span>
      {order.can_cancel && <button type="button" className="text-button" disabled={busy} onClick={() => onSay("cancel my order")}>Cancel this order</button>}
    </div>
  );
}

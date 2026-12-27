"use client";
import { useEffect, useState } from "react";
import type { GroupView } from "@/commerce/group";
import { api, rupees, words } from "./client";
import { VegMark, Wordmark } from "./marks";

export function Group({ token }: { token: string }) {
  const [view, setView] = useState<GroupView | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState("");

  useEffect(() => {
    const load = () => api<GroupView>(`/api/group/${token}`).then(setView, (e: Error) => setError(e.message));
    void load();
    const timer = setInterval(load, 6000);
    return () => clearInterval(timer);
  }, [token]);

  async function add(dish_id: string) {
    if (!name.trim()) return setError("Enter your name first, so your friend knows who added what.");
    setError("");
    setAdding(dish_id);
    try {
      setView(await api<GroupView>(`/api/group/${token}`, { body: { dish_id, name } }));
    } catch (e) {
      setError((e as Error).message);
    }
    setAdding("");
  }

  return (
    <main className="page">
      <Wordmark />
      {!view ? <p>{error || "Opening the cart"}</p> : !view.restaurant ? <><h1>This order is closed</h1><p>{view.host} has already ordered or emptied the cart.</p></> : (
        <>
          <h1>Add to {view.host}'s order from {view.restaurant}</h1>
          <p>Only dishes that suit the group are shown: {view.rules.diet}{view.rules.allergens.length > 0 && `, no ${view.rules.allergens.map(words).join(", ")}`}. {view.host} reviews and pays.</p>
          <div className="group">
            <div>
              <label className="field field-dark"><span>Your name</span><input value={name} maxLength={30} autoComplete="given-name" onChange={(e) => setName(e.target.value)} /></label>
              {error && <p role="alert" className="form-error">{error}</p>}
              <ul className="dishes">
                {view.dishes.map((d) => (
                  <li key={d.id}><VegMark type={d.veg_type} /><span>{d.name}{d.allergens.length > 0 && <small>contains {d.allergens.map(words).join(", ")}</small>}</span><b>{rupees(d.price)}</b>
                    <button type="button" disabled={adding === d.id} onClick={() => add(d.id)}>{adding === d.id ? "Adding" : "Add"}</button></li>
                ))}
              </ul>
            </div>
            <div className="paper bill">
              <p className="bill-head">{view.restaurant}</p>
              <ul className="lines lines-static">{view.items.map((i) => <li key={i.name + i.added_by}><span className="line-name">{i.quantity} × {i.name}{i.added_by && <small>added by {i.added_by}</small>}</span><span className="line-total">{rupees(i.line_total)}</span></li>)}</ul>
              <dl className="totals"><div className="grand"><dt>Total</dt><dd>{rupees(view.total)}</dd></div></dl>
            </div>
          </div>
        </>
      )}
    </main>
  );
}

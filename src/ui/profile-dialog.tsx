"use client";
import { useEffect, useRef, useState } from "react";
import type { User } from "@/auth/users";
import type { City } from "@/commerce/places";
import { api } from "./client";
import { ProfileFields, toProfileBody, type ProfileDraft } from "./profile-fields";

export function ProfileDialog({ user, onClose, onSaved }: { user: User; onClose: () => void; onSaved: (u: User) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(user.name);
  const [draft, setDraft] = useState<ProfileDraft>({ city: user.city as City, area: user.area, address: user.address, diet: user.diet, allergens: user.allergens, budget: user.budget ? String(user.budget) : "" });
  const [error, setError] = useState("");
  useEffect(() => dialog.current?.showModal(), []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      const { user: saved } = await api<{ user: User }>("/api/me", { method: "PUT", body: { ...toProfileBody(draft), name } });
      onSaved(saved);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <dialog ref={dialog} className="paper check" onClose={onClose} aria-label="Your profile">
      <form onSubmit={save}>
        <p className="bill-head">Your profile</p>
        <label className="field"><span>Name</span><input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <ProfileFields value={draft} onChange={setDraft} withAddress />
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="ink-button">Save profile</button>
        <button type="button" className="text-button" onClick={onClose}>Close without saving</button>
      </form>
    </dialog>
  );
}

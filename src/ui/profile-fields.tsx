"use client";
import { TRACKED_ALLERGENS, type Diet } from "@/commerce/guardrails";
import { AREAS, CITIES, type City } from "@/commerce/places";
import { words } from "./client";

export interface ProfileDraft {
  city: City;
  area: string;
  address: string;
  diet: Diet;
  allergens: string[];
  budget: string;
}
export const EMPTY_PROFILE: ProfileDraft = { city: "Bengaluru", area: "MG Road", address: "", diet: "veg", allergens: [], budget: "500" };
export const toProfileBody = (p: ProfileDraft) => ({ ...p, budget: p.budget ? Number(p.budget) : null });

const DIET_LABELS: Record<Diet, string> = { veg: "Veg", jain: "Jain", eggetarian: "Veg + egg", nonveg: "Non-veg" };

export function ProfileFields({ value, onChange, withAddress }: { value: ProfileDraft; onChange: (p: ProfileDraft) => void; withAddress?: boolean }) {
  const set = (patch: Partial<ProfileDraft>) => onChange({ ...value, ...patch });
  const toggle = (a: string) => set({ allergens: value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] });
  return (
    <>
      <div className="field-row">
        <label className="field">
          <span>City</span>
          <select value={value.city} onChange={(e) => { const city = e.target.value as City; set({ city, area: Object.keys(AREAS[city])[0]!, address: "" }); }}>
            {CITIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Area</span>
          <select value={value.area} onChange={(e) => set({ area: e.target.value, address: "" })}>
            {Object.keys(AREAS[value.city]).map((a) => <option key={a}>{a}</option>)}
          </select>
        </label>
      </div>
      {withAddress && (
        <label className="field">
          <span>Address</span>
          <input value={value.address} maxLength={200} autoComplete="street-address" placeholder="Flat, building, street" onChange={(e) => set({ address: e.target.value })} />
        </label>
      )}
      <fieldset className="field">
        <legend>I eat</legend>
        <div className="picks">
          {(Object.keys(DIET_LABELS) as Diet[]).map((d) => (
            <label key={d} className="pick"><input type="radio" name="diet" checked={value.diet === d} onChange={() => set({ diet: d })} /><span>{DIET_LABELS[d]}</span></label>
          ))}
        </div>
      </fieldset>
      <fieldset className="field">
        <legend>Allergic to</legend>
        <div className="picks">
          {TRACKED_ALLERGENS.map((a) => (
            <label key={a} className="pick"><input type="checkbox" checked={value.allergens.includes(a)} onChange={() => toggle(a)} /><span>{words(a)}</span></label>
          ))}
        </div>
      </fieldset>
      <label className="field field-budget">
        <span>Usual budget</span>
        <span className="money"><i>₹</i><input type="number" inputMode="numeric" min={50} max={100000} step={50} value={value.budget} placeholder="No limit" onChange={(e) => set({ budget: e.target.value })} /></span>
      </label>
    </>
  );
}

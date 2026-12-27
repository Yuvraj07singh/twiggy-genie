/** The square veg / egg / non-veg mark printed on every food packet and menu in India. */
export function VegMark({ type }: { type: "veg" | "egg" | "nonveg" }) {
  const label = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" }[type];
  return <span className={`mark mark-${type}`} role="img" aria-label={label} title={label} />;
}

export function Wordmark() {
  return <span className="wordmark">Twiggy Genie</span>;
}

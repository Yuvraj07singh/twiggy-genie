"use client";
import { useState } from "react";
import { api } from "./client";
import { Wordmark } from "./marks";
import { EMPTY_PROFILE, ProfileFields, toProfileBody } from "./profile-fields";

type Mode = "guest" | "signup" | "login";
const ACTIONS: Record<Mode, { path: string; button: string; busy: string }> = {
  guest: { path: "/api/auth/demo", button: "Start ordering", busy: "Setting your table" },
  signup: { path: "/api/auth/signup", button: "Create account", busy: "Creating account" },
  login: { path: "/api/auth/login", button: "Log in", busy: "Logging in" },
};

export function Welcome() {
  const [mode, setMode] = useState<Mode>("guest");
  const [profile, setProfile] = useState(EMPTY_PROFILE);
  const [login, setLogin] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const action = ACTIONS[mode];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = mode === "login" ? { email: login.email, password: login.password } : { ...toProfileBody(profile), ...(mode === "signup" && login) };
      await api(action.path, { body });
      window.location.assign("/");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="welcome">
      <section className="pitch">
        <Wordmark />
        <h1>Say what you feel like eating.</h1>
        <p>Genie finds it nearby, keeps your allergies and diet out of the way, and orders only after you say yes.</p>
        <ul className="said">
          <li>Something spicy under ₹300, in 30 minutes, no peanuts</li>
          <li>300 ke andar kuch teekha mangwa do</li>
          <li>Swap the paneer for something less spicy</li>
        </ul>
        <p className="pitch-links"><a href="/connect">Use it from Claude or Cursor</a><a href="/evals">See how it scores</a></p>
      </section>

      <form className="paper check" onSubmit={submit}>
        <div className="tabs" role="tablist" aria-label="How to start">
          {(["guest", "signup", "login"] as Mode[]).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setError(""); }}>
              {{ guest: "Guest", signup: "Sign up", login: "Log in" }[m]}
            </button>
          ))}
        </div>
        {mode !== "guest" && (
          <>
            {mode === "signup" && <label className="field"><span>Name</span><input required maxLength={60} autoComplete="name" value={login.name} onChange={(e) => setLogin({ ...login, name: e.target.value })} /></label>}
            <label className="field"><span>Email</span><input required type="email" autoComplete="email" value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} /></label>
            <label className="field"><span>Password</span><input required type="password" minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} /></label>
          </>
        )}
        {mode !== "login" && <ProfileFields value={profile} onChange={setProfile} withAddress={mode === "signup"} />}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="ink-button" disabled={busy}>{busy ? action.busy : action.button}</button>
        {mode === "guest" && <p className="fine">No sign-up needed. You get your own private cart.</p>}
      </form>
    </main>
  );
}

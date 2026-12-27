"use client";
import { useEffect, useState } from "react";
import { api } from "./client";

export function Connect({ signedIn }: { signedIn: boolean }) {
  const [origin, setOrigin] = useState("https://your-app.vercel.app");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);

  async function create() {
    setError("");
    try {
      const { token: fresh } = signedIn
        ? await api<{ token: string }>("/api/mcp-token", { method: "POST" })
        : await api<{ token: string }>("/api/eval/token", { body: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 } });
      setToken(fresh);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const url = `${origin}/mcp`;
  const t = token || "YOUR_TOKEN";
  return (
    <>
      <section>
        <h2>Get a token</h2>
        <p>{signedIn ? "The token acts as you: your cart, your address, your allergies. Making a new one switches the old one off." : "You're not logged in, so this makes a test user in Bengaluru who is vegetarian and allergic to peanuts. Log in first to use your own profile."}</p>
        <button type="button" className="gold-button" onClick={create}>{token ? "Make a new token" : signedIn ? "Create my token" : "Create a test token"}</button>
        {token && <Code label="Token (shown once)" text={token} />}
        {error && <p role="alert">{error}</p>}
      </section>
      <section>
        <h2>Add it to your app</h2>
        <Code label="Claude Desktop: Settings, Developer, Edit config. Needs Node.js" text={JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${t}` } } } }, null, 2)} />
        <Code label="Cursor: .cursor/mcp.json" text={JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)} />
        <Code label="Claude Code" text={`claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${t}"`} />
        <Code label="MCP Inspector" text={`npx @modelcontextprotocol/inspector --cli ${url} --transport http --header "Authorization: Bearer ${t}" --method tools/list`} />
      </section>
      <section>
        <h2>Test token from a script</h2>
        <Code label="Any profile, no login" text={`curl -X POST ${origin}/api/eval/token \\\n  -H "Content-Type: application/json" \\\n  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`} />
      </section>
    </>
  );
}

function Code({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {});
  return (
    <figure className="code">
      <figcaption>{label}<button type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button></figcaption>
      <pre>{text}</pre>
    </figure>
  );
}

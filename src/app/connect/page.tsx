import { currentUser } from "@/http/api";
import { Connect } from "@/ui/connect";
import { Wordmark } from "@/ui/marks";

export const metadata = { title: "Connect an AI app | Twiggy Genie" };

export default async function ConnectPage() {
  return (
    <main className="page">
      <a href="/"><Wordmark /></a>
      <h1>Order from Claude, Cursor or any MCP app</h1>
      <p>Twiggy speaks MCP over Streamable HTTP. Your assistant gets the same tools Genie uses, with the same rules: it can't add something you're allergic to, and it can't order without a confirmation.</p>
      <Connect signedIn={(await currentUser()) !== null} />
    </main>
  );
}

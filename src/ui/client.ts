import type { GenieEvent } from "@/agent/types";

/** JSON call to our own API. Throws the server's message, which is written to be shown. */
export async function api<T>(path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.token && { Authorization: `Bearer ${init.token}` }) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error?.message ?? "The server didn't answer. Check your connection and try again.");
  return json as T;
}

export type ChatEvent = GenieEvent | { type: "conversation"; id: string };

/** Sends a chat message and yields the server-sent events as they arrive. */
export async function* chatStream(message: string, conversationId?: string, token?: string): AsyncGenerator<ChatEvent> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ message, conversation_id: conversationId }),
  });
  if (!res.ok || !res.body) {
    const json = await res.json().catch(() => null);
    throw new Error(json?.error?.message ?? "Genie didn't answer. Try again.");
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split("\n\n");
    buffer = parts.pop()!;
    for (const p of parts) if (p.startsWith("data: ")) yield JSON.parse(p.slice(6)) as ChatEvent;
  }
}

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
export const words = (s: string) => s.replace(/_/g, " ");

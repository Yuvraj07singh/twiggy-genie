/** Streams an async generator as server-sent events. Stops the generator when the browser goes away. */
export function sse(events: AsyncGenerator<object>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await events.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
      } catch (e) {
        console.error("stream failed", e);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: "Something went wrong. Try again." })}\n\n`));
        controller.close();
      }
    },
    cancel: async () => void (await events.return(undefined)),
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" },
  });
}

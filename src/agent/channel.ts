/** Lets code push events while a generator hands them out in order. Used to stream tool calls the moment they start. */
export class Channel<T> {
  private queue: T[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push = (item: T) => {
    this.queue.push(item);
    this.wake?.();
  };
  close = () => {
    this.closed = true;
    this.wake?.();
  };
  async *drain(): AsyncGenerator<T> {
    for (;;) {
      while (this.queue.length) yield this.queue.shift()!;
      if (this.closed) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = null;
    }
  }
}

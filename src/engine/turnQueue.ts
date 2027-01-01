/** Per-chat reservation queue. Reservations are made synchronously at submit time. */
export class TurnQueue {
  private tails = new Map<string, Promise<void>>();

  reserve(key: string): { previous?: Promise<void>; release: () => void } {
    const previous = this.tails.get(key);
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    this.tails.set(key, done);
    return {
      previous,
      release: () => {
        finish();
        if (this.tails.get(key) === done) this.tails.delete(key);
      },
    };
  }
}

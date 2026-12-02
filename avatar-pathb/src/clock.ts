/**
 * The app's single clock. Every timed thing (word clock, board writing,
 * mixer, IK, the fake server's pauses, pointing holds) runs on it, so a frame
 * step of N ms moves everything by exactly N ms. In normal mode the render loop
 * advances it with the real frame time; in capture mode (`?capture=1`) tests
 * call `window.__advance(ms)` for a deterministic, smooth video.
 */
interface Timer {
  id: number;
  at: number;
  fn: () => void;
}

class Clock {
  /** Milliseconds since start (virtual). */
  now = 0;
  private timers: Timer[] = [];
  private nextId = 1;

  setTimeout(fn: () => void, ms: number): number {
    const t = { id: this.nextId++, at: this.now + Math.max(0, ms), fn };
    this.timers.push(t);
    return t.id;
  }

  clearTimeout(id: number | null | undefined): void {
    if (id) this.timers = this.timers.filter((t) => t.id !== id);
  }

  sleep(ms: number): Promise<void> {
    return new Promise((r) => this.setTimeout(r, ms));
  }

  /** Advance the clock and fire due timers (in time order). */
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.now = Math.max(this.now, due.at);
      due.fn();
    }
    this.now = end;
  }
}

export const clock = new Clock();

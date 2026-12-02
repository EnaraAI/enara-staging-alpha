import type { BoardEngine, Box, DrawGeom, InkColor, ShapeKind } from '../board/BoardEngine';
import type { MotionEngine, LookTarget, Mood } from '../motion/MotionEngine';
import { MS_PER_WORD } from './Director';
import { validateEvent, type LessonEvent } from './types';
import { clock } from '../clock';

/**
 * Plays the Lesson Stream on the student's device.
 *
 * - A fake WORD CLOCK (no TTS yet, ≈2.5 words/s) "speaks" each utterance; every
 *   event fires when its anchor word is spoken, never at a fixed time.
 * - `seq`: duplicates are dropped; an event that arrives after its word was
 *   already spoken is LATE → the board jumps to the final state and the motion
 *   is skipped, so the board is always correct.
 * - `blocking:true` makes the speech wait for the writing; `false` = the
 *   teacher talks while writing.
 * - `v` is checked.
 */

interface Utterance {
  utt: string;
  words: string[];
  spoken: number; // words spoken so far
  t: number; // ms into the current word
  holds: number; // blocking actions in progress
  queue: LessonEvent[];
  ended: boolean;
  cancelled: boolean;
  /** The student interrupted: stop speaking at once, wait for utt.cancel. */
  muted?: boolean;
}

export interface PlayerHooks {
  onCaption(words: string[], spoken: number, utt: string | null): void;
  onLog(dir: 'in' | 'out' | 'note', ev: LessonEvent | null, note?: string): void;
  onHandover(active: boolean): void;
  onUttEnd(utt: string, cancelled: boolean): void;
}

export class StreamPlayer {
  private utts = new Map<string, Utterance>();
  private current: Utterance | null = null;
  private seen = new Set<number>();
  private maxSeq = 0;
  /** Board actions that need the writing hand run one after another. */
  private handQueue: Promise<unknown> = Promise.resolve();
  private handEpoch = 0;
  msPerWord = MS_PER_WORD;
  /** "hand" mode is honoured only on tier A (set by the app); otherwise it falls back to "appear". */
  handAllowed = true;
  readonly received: LessonEvent[] = [];

  constructor(
    private board: BoardEngine,
    private motion: MotionEngine,
    private hooks: PlayerHooks,
  ) {}

  get speaking(): boolean {
    return !!this.current && !this.current.ended;
  }
  get currentUtt(): string | null {
    return this.current?.utt ?? null;
  }
  get currentWord(): number {
    return this.current?.spoken ?? 0;
  }

  /** An event arrives from the transport. */
  receive(ev: LessonEvent): void {
    const err = validateEvent(ev);
    if (err) {
      this.hooks.onLog('note', ev, `rejected: ${err}`);
      return;
    }
    if (this.seen.has(ev.seq)) {
      this.hooks.onLog('note', ev, `duplicate seq ${ev.seq} dropped`);
      return;
    }
    this.seen.add(ev.seq);
    this.received.push(ev);
    this.hooks.onLog('in', ev);
    if (ev.seq < this.maxSeq) this.hooks.onLog('note', ev, `seq ${ev.seq} arrived after ${this.maxSeq} (out of order)`);
    this.maxSeq = Math.max(this.maxSeq, ev.seq);

    if (ev.type === 'utt.start') {
      this.startUtt(ev);
      return;
    }
    if (ev.type === 'utt.cancel') {
      this.cancelUtt(ev.utt);
      return;
    }
    const u = this.utts.get(ev.utt);
    if (ev.type === 'utt.words') {
      if (u) u.words = (ev.words as { w: string }[]).map((x) => x.w);
      return;
    }
    if (!u || u.cancelled) {
      // Utterance unknown/cancelled: apply board results only, skip motion.
      this.dispatch(ev, true);
      return;
    }
    if (u.ended || ev.anchor.word < u.spoken) {
      this.hooks.onLog('note', ev, `late (word ${ev.anchor.word} already spoken) → jump to final state, motion skipped`);
      this.dispatch(ev, true);
      return;
    }
    u.queue.push(ev);
    u.queue.sort((a, b) => a.anchor.word - b.anchor.word || a.seq - b.seq);
    this.flush(u);
  }

  private startUtt(ev: LessonEvent): void {
    if (this.current && !this.current.ended) this.finishUtt(this.current, false);
    const u: Utterance = { utt: ev.utt, words: String(ev.text ?? '').split(/\s+/).filter(Boolean), spoken: 0, t: 0, holds: 0, queue: [], ended: false, cancelled: false };
    this.utts.set(ev.utt, u);
    this.current = u;
    this.motion.setBase('talking');
    this.motion.setSpeaking(true);
    this.hooks.onCaption(u.words, 0, u.utt);
  }

  private cancelUtt(utt: string): void {
    const u = this.utts.get(utt);
    if (!u) return;
    u.cancelled = true;
    // Never leave the board half-written: anything already started finishes instantly.
    for (const el of this.board.list()) if (el.state === 'writing') this.board.finish(el.id);
    u.queue = [];
    this.handEpoch++;
    this.handQueue = Promise.resolve();
    this.motion.cancel();
    this.finishUtt(u, true);
    this.motion.setBase('listening');
  }

  private finishUtt(u: Utterance, cancelled: boolean): void {
    if (u.ended) return;
    u.ended = true;
    if (this.current === u) {
      this.motion.setSpeaking(false);
      if (!cancelled && this.motion.base === 'talking') this.motion.setBase('idle');
      this.hooks.onCaption(u.words, cancelled ? u.spoken : u.words.length, null);
    }
    this.hooks.onUttEnd(u.utt, cancelled);
  }

  /**
   * The student started talking: the device stops the teacher's speech NOW
   * (it does not wait for the server's utt.cancel) and listens.
   */
  interruptLocal(): void {
    const u = this.current;
    if (!u || u.ended) return;
    u.muted = true;
    this.motion.setSpeaking(false);
    this.motion.setBase('listening');
  }

  /** Advance the word clock. */
  update(dtMs: number): void {
    const u = this.current;
    if (!u || u.ended || u.muted) return;
    this.flush(u);
    if (u.holds > 0) return; // blocking write in progress: the speech waits
    if (u.spoken < u.words.length) {
      u.t += dtMs;
      if (u.t >= this.msPerWord) {
        u.t -= this.msPerWord;
        u.spoken++;
        this.hooks.onCaption(u.words, u.spoken, u.utt);
        this.flush(u);
      }
    }
    if (u.spoken >= u.words.length && u.queue.length === 0 && u.holds === 0) {
      // utt.end is itself a queued event anchored to the last word; if it never
      // arrives (lost), end anyway once every word was spoken.
      if (!this.received.some((e) => e.utt === u.utt && e.type === 'utt.end')) return;
      this.finishUtt(u, false);
    }
    // While talking (not writing) the motion engine's "talking" state should hold.
    if (u.spoken < u.words.length && this.motion.base !== 'talking' && this.motion.base !== 'thinking') this.motion.setBase('talking');
  }

  private flush(u: Utterance): void {
    while (u.queue.length && u.queue[0].anchor.word <= u.spoken && u.holds === 0) {
      const ev = u.queue.shift()!;
      if (ev.type === 'utt.end') {
        if (u.spoken >= u.words.length) this.finishUtt(u, false);
        else u.queue.unshift(ev);
        return;
      }
      const blocking = ev.blocking === true;
      const p = this.dispatch(ev, false);
      if (blocking && p) {
        u.holds++;
        p.finally(() => {
          u.holds--;
        });
      }
    }
  }

  /** Apply one event. `late` = final state only (no animation, no motion). */
  private dispatch(ev: LessonEvent, late: boolean): Promise<unknown> | null {
    const b = this.board;
    const m = this.motion;
    switch (ev.type) {
      case 'board.write': {
        const at = ev.at as [number, number] | 'auto';
        const opts = { size: ev.size as 's' | 'm' | 'l', color: ev.color as InkColor, est_ms: ev.est_ms as number };
        if (late) return b.write(ev.id as string, ev.content as string, at, ev.kind as 'text' | 'math', { ...opts, instant: true });
        if (this.handMode(ev)) {
          // "hand": the teacher walks/turns into reach and writes; the hand follows the ink (IK).
          return this.withHand(async () => {
            const el = await b.write(ev.id as string, ev.content as string, at, ev.kind as 'text' | 'math', {
              ...opts,
              before: async (first) => {
                await m.approachWrite(first);
                await m.beginWrite(first);
              },
            });
            m.endWrite();
            await this.stepAside();
            return el;
          });
        }
        // "appear" (default): the board reveals the ink by itself; the teacher presents it.
        return this.appear((before) => b.write(ev.id as string, ev.content as string, at, ev.kind as 'text' | 'math', { ...opts, before }));
      }
      case 'board.draw': {
        const g: DrawGeom = {
          from: asUV(ev.from), to: asUV(ev.to), at: ev.at === 'auto' ? 'auto' : asUV(ev.at), size: asUV(ev.size),
          fn: ev.fn as string | undefined, xRange: asUV(ev.x), rows: ev.rows as string | undefined, src: ev.src as string | undefined,
        };
        const opts = { color: ev.color as InkColor, est_ms: ev.est_ms as number };
        if (late) return b.draw(ev.id as string, ev.shape as ShapeKind, g, { ...opts, instant: true });
        if (this.handMode(ev)) {
          return this.withHand(async () => {
            await b.draw(ev.id as string, ev.shape as ShapeKind, g, {
              ...opts,
              before: async (first) => {
                await m.approachWrite(first);
                await m.beginWrite(first);
              },
            });
            m.endWrite();
            await this.stepAside();
          });
        }
        return this.appear((before) => b.draw(ev.id as string, ev.shape as ShapeKind, g, { ...opts, before }));
      }
      case 'board.highlight': {
        if (late) return b.highlight(ev.id as string, ev.part as string | undefined, { instant: true });
        if (this.handMode(ev)) {
          return this.withHand(async () => {
            const box = await b.partBox(ev.id as string, ev.part as string | undefined);
            const first: [number, number] = box ? [box.x + box.w + 0.012, box.y + box.h / 2] : [0.5, 0.5];
            if (box) await m.approachWrite(first);
            await m.beginWrite(first);
            await b.highlight(ev.id as string, ev.part as string | undefined, { color: ev.color as InkColor, est_ms: ev.est_ms as number });
            m.endWrite();
            await this.stepAside();
          });
        }
        // Appear: the mark draws itself while the teacher points at the named part.
        const hl = b.highlight(ev.id as string, ev.part as string | undefined, { color: ev.color as InkColor, est_ms: ev.est_ms as number });
        void this.withHand(async () => {
          const box = await b.partBox(ev.id as string, ev.part as string | undefined);
          if (box) await m.point([box.x + box.w / 2, box.y + box.h / 2], 1600);
        });
        return hl;
      }
      case 'board.erase':
        b.erase(ev.id as string);
        return null;
      case 'board.clear':
        b.clear();
        this.hooks.onHandover(false);
        return null;
      case 'board.handover': {
        const el = b.handover(ev.id as string, (ev.zone as 'right') ?? 'right');
        this.hooks.onHandover(true);
        if (late) return null;
        return this.withHand(async () => {
          await m.goto('home');
          const c: [number, number] = [el.box.x + el.box.w / 2, el.box.y + el.box.h / 2];
          m.look(c);
        });
      }
      case 'avatar.point': {
        if (late) return null;
        return this.withHand(async () => {
          let at = asUV(ev.at);
          if (!at && ev.id) {
            const box = await b.partBox(ev.id as string, ev.part as string | undefined);
            if (box) at = [box.x + box.w / 2, box.y + box.h / 2];
          }
          if (at) await m.point(at, (ev.hold_ms as number) ?? 1600);
        });
      }
      case 'avatar.goto':
        if (late) return null;
        return this.withHand(() => m.goto(ev.at === 'home' ? 'home' : (asUV(ev.at) ?? 'home')));
      case 'avatar.look': {
        if (late) return null;
        const t = ev.target;
        const target: LookTarget = t === 'student' || t === 'board' ? t : (asUV(t) ?? 'student');
        // Look commands are applied after the hand finished what it was doing.
        return this.withHand(async () => m.look(target));
      }
      case 'avatar.mood':
        m.mood(ev.mood as Mood);
        return null;
      case 'body.gesture': {
        // No gesture model yet (SMPL-X batches): accepted and logged. A named
        // gesture that matches a clip state is played as a stand-in.
        if (late || ev.name !== 'thinking') return null;
        const ms = (ev.est_ms as number) || 2000;
        return this.withHand(async () => {
          m.setSpeaking(false);
          m.setBase('thinking');
          await clock.sleep(ms);
          m.setBase(this.speaking ? 'talking' : 'idle');
          if (this.speaking) m.setSpeaking(true);
        });
      }
      case 'face.frames':
        return null; // accepted and logged; no face model yet
      default:
        return null;
    }
  }

  /** Resolves when every queued board action that needs the hand is done. */
  async handIdle(): Promise<void> {
    let q: Promise<unknown>;
    do {
      q = this.handQueue;
      await q;
    } while (q !== this.handQueue);
  }

  /** Hand mode only when the event asks for it AND the tier can show it (A). */
  private handMode(ev: LessonEvent): boolean {
    return ev.mode === 'hand' && this.handAllowed;
  }

  /**
   * Appear mode: start the board element now (no hand queue, no walking) and
   * let the teacher "present" it: half-turn, arm towards it, eyes on it while
   * it reveals, then back to the student.
   */
  private appear<T>(start: (before: (first: [number, number], box: Box) => Promise<void>) => Promise<T>): Promise<T> {
    let finished!: () => void;
    const done = new Promise<void>((r) => (finished = r));
    const p = start(async (_first, box) => {
      this.motion.present([box.x + box.w / 2, box.y + box.h / 2], done);
    });
    p.finally(finished);
    return p;
  }

  /**
   * After a hand-mode step, go back to the side stand point (never idle in
   * front of the board's content) unless another hand action is queued.
   * It runs inside the hand queue, so the Director waits for it before the
   * next sentence.
   */
  private async stepAside(): Promise<void> {
    if (this.handPending <= 1) await this.motion.goto('home');
  }

  private handPending = 0;

  private withHand<T>(fn: () => Promise<T>): Promise<T | undefined> {
    const epoch = this.handEpoch;
    this.handPending++;
    const run = this.handQueue.then(() => (epoch === this.handEpoch ? fn() : undefined)).finally(() => this.handPending--);
    this.handQueue = run.catch(() => undefined);
    return run;
  }
}

function asUV(v: unknown): [number, number] | undefined {
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number') ? (v as [number, number]) : undefined;
}

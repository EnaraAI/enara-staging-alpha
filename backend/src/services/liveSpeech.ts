// The live call's inline speech (avatar.controller.ts streamAvatarAnswer, X-Enara-Speech: inline): each spoken sentence is
// voiced as soon as it is complete and written to the reply stream in order: {say, s, gesture?}, its audio as base64 {audio, s}
// lines (16 kHz 16-bit mono PCM), then {said: s}.
//
// avatarLiveTutor (CONTRACT_AVATAR_LIVE_TUTOR.md): while the browser watches the call's avatar room, a sentence's audio and its
// gesture go to the room instead (POST /api/speak with the session's next seq), and the browser gets {say, s, gesture?, avatar:
// seconds} and {said} with no audio, so it never plays a second voice.
// Latency fix (owner, 9 Dec 2026, "Part 1"): the room's audio is STREAMED. Our voice's first audio comes after about 0.3 s while a
// whole sentence takes about 2 s, so a sentence is no longer read whole before it goes out: its PCM is sent in pieces as it arrives
// (each piece a WAV of its own and a seq of its own; the card plays the pieces of a call back to back on one sample timeline, its
// lips driven by the same samples, so lip sync and audio_lead are unchanged). The first piece goes out once FIRST_PIECE_S of audio
// is there (or the sentence ended), every later one as soon as the piece before it was taken, with what came meanwhile; a piece is
// cut at the quietest 10 ms near its end. The browser gets {say ... avatar: seconds} with the first piece (an estimate when more is
// coming) and {avatar_s: seconds, s} with the sentence's real length once it is all sent.
// `final` no longer holds a sentence back until the next one exists: the reply's end is sent as its own short piece (0.1 s of
// silence, final: true) after the last sentence.
// A gateway error or a wait over 2 s: the reply falls back to the local voice from that sentence on ({avatar: 'fallback'} once, then
// the usual lines, the sentence's audio from its start); after a time-out, or when part of the sentence was already in the room,
// the room is told to stop ({stopped: true}), since it might still play it (never two voices). After a barge-in (the call's
// /interrupt), nothing more of the interrupted reply is sent anywhere.
import { GatewayError, interruptRoom, pcmToWav, speakSentence, type GatewayConfig } from './avatarGateway';
import type { Gesture } from './liveGestures';
import { stripMarkdownForSpeech } from './speechText';

export interface LiveSpeechAvatar {
  gw: GatewayConfig;
  room: string;
  /** The session's next sentence number (increasing across the whole call), or null when the student interrupted this reply:
   *  then no more of it is sent to the room or to the browser. */
  nextSeq(): Promise<number | null>;
  /** Per-piece timing (9 Dec 2026 streaming diagnosis): logged by the caller, numbers only. */
  onPiece?(info: PieceTiming): void;
  /** Called once, when this reply falls back to the local voice. */
  onFallback(info: { reason: GatewayError['reason'] | 'error'; status: number | null; sentence: number; sent: number }): void;
  timeoutMs?: number;
}

export interface PieceTiming {
  sentence: number; seq: number; bytes: number; first: boolean; last: boolean;
  /** ms from the reply's start: the sentence was said (text ready), its first audio byte came, this piece was ready, the room took it. */
  saidMs: number; voiceMs: number | null; readyMs: number; ackMs: number;
}

export interface LiveSpeechOptions {
  write(line: Record<string, unknown>): void;
  closed(): boolean;
  /** The sentence's TTS audio, 16 kHz 16-bit mono PCM or (for the room) MP3, or null (speech cap reached, voice failed). `plain` is
   *  the sentence before voiceText (no numbers read out), for the call's speech cap.
   *  gesture (ourVoice): the sentence's final gesture, which sets the voice's mood (services/ourVoice.ts moodOf). */
  synthesize(sentence: string, format: SpeechFormat, plain: string, gesture?: Gesture): Promise<ReadableStream<Uint8Array> | null>;
  /** The sentence's final gesture (avatarGestures), from the sentence as written. */
  gesture?(written: string): Gesture | null | undefined;
  /** smartScreen: whether the sentence reveals the board's next part (its [b:next] tag, or a "look at the board"). */
  board?(written: string): boolean;
  avatar?: LiveSpeechAvatar | null;
  /** fushaTashkeel: the sentence as the learner reads it ({say} caption, the room's text) when it differs from what the voice
   *  gets (services/tashkeel.ts displayArabic: the voice gets the full tashkeel, the caption is shown without it). */
  caption?(spoken: string): string;
  /** fushaTashkeel: the sentence as the VOICE gets it when it differs from the written one (services/fushaNumbers.ts: digits and
   *  maths symbols read out as fusha words). The caption and the room's text keep the written form. */
  voiceText?(sentence: string): string;
  /** After each sentence's {said}. */
  afterSentence?(): void;
  onSpeechError?(error: unknown): void;
}

/** Runs each step only after the previous one has settled, so the steps run in the order they were asked for.
 *  avatar.controller.ts counts each sentence against the call's speech cap (a database write) before handing it to the voice;
 *  those writes can finish out of order, and then a later sentence took our voice's one-at-a-time turn first while the earlier
 *  one, played first, waited the queue's 20 s cap (lms-test check, 6 Dec 2026: "Look at the word she in the sentence." 19.7 s). */
export function inOrder(): <T>(step: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(step: () => Promise<T>): Promise<T> => {
    const p = last.then(step);
    last = p.catch(() => undefined);
    return p;
  };
}

// While a sentence waits for its audio (our voice's GPU container cold-starts in about 2 minutes), the reply stream would carry no
// bytes, and a proxy or client cuts an idle response (lms-test check, 6 Dec 2026: "terminated" after about 2 minutes). So a
// {wait: 'voice', s} line goes out after WAIT_FIRST_MS and then every WAIT_EVERY_MS until the audio comes; the browser shows
// "the teacher is getting ready" on it and ignores it otherwise.
export const WAIT_FIRST_MS = 1_500;
export const WAIT_EVERY_MS = 10_000;
export type SpeechFormat = 'pcm' | 'mp3';

// The room's pieces (16 kHz 16-bit mono PCM, 32 000 bytes a second). FIRST_PIECE_S: enough for the card to start speaking while
// the rest is made (our voice makes about 3 s of speech a second), short enough that the first sound comes early.
const PCM_BYTES_PER_S = 32_000;
export const FIRST_PIECE_S = 0.6;
export const NEXT_PIECE_S = 0.4;
const MAX_PIECE_S = 20; // well under the contract's 2 MB a request
// The card drops audio under 800 samples (avatar-hybrid/modal_live.py), so no piece is shorter than 0.1 s (padded with silence).
const MIN_PIECE_BYTES = 3_200;
/** The reply's end for the room: 0.1 s of silence with final: true. */
export const FINAL_MARK_BYTES = 3_200;

/** A first guess of how long a sentence sounds (until its real length is known): about 0.08 s a letter, tashkeel not counted. */
export function estimateSeconds(text: string): number {
  const letters = text.replace(/[\u064B-\u0652\u0670\u0640]/g, '').replace(/\s+/g, ' ').trim().length;
  return Math.max(0.5, Math.round(letters * 0.08 * 100) / 100);
}

/** Where to cut `buf` (an even byte count of 16-bit PCM): the end of its quietest 10 ms frame in the last 0.2 s, so a late next
 *  piece leaves its gap in a pause rather than inside a sound. */
export function quietCut(buf: Buffer): number {
  const frame = 320; // 10 ms
  const end = buf.length - (buf.length % 2);
  const from = Math.max(0, end - 6_400);
  let best = end;
  let low = Infinity;
  for (let at = end - frame; at >= from; at -= frame) {
    let e = 0;
    for (let k = at; k < at + frame; k += 2) { const v = buf.readInt16LE(k); e += v * v; }
    if (e < low) { low = e; best = at + frame; }
  }
  return best >= MIN_PIECE_BYTES ? best : end;
}

const round2 = (x: number) => Math.round(x * 100) / 100;
/** A voice stream this reply will not speak: cancelled as soon as it exists, so our voice's per-call turn is freed at once. */
const dropVoice = (voiced: Promise<ReadableStream<Uint8Array> | null>) => { void voiced.then((s) => s?.cancel()).catch(() => undefined); };

export class LiveSpeech {
  private chain: Promise<void> = Promise.resolve();
  private count = 0;
  private ended = false;
  private halted = false;
  private wakeUp: () => void = () => undefined;
  private avatar: LiveSpeechAvatar | null;
  readonly avatarReply: boolean;
  /** Pieces the avatar room took (sentences in pieces; the final mark not counted), and when the first audio was ready (sent or
   *  accepted). */
  avatarSent = 0;
  firstAudioAt?: number;

  private readonly started = Date.now();

  constructor(private readonly o: LiveSpeechOptions) {
    this.avatar = o.avatar ?? null;
    this.avatarReply = !!this.avatar;
  }

  get sentences(): number {
    return this.count;
  }

  /** True when this reply started on the avatar room and fell back to the local voice. */
  get fellBack(): boolean {
    return this.avatarReply && !this.avatar;
  }

  /** Wakes a waiting sentence (call when the browser stops reading). */
  wake(): void {
    this.wakeUp();
  }

  say(written: string): void {
    // Spoken words only: no Markdown symbols, citation markers or LaTeX (the written reply keeps them).
    const sentence = stripMarkdownForSpeech(written);
    if (!sentence) return;
    const gesture = this.o.gesture?.(written) ?? undefined;
    const board = this.o.board?.(written) ? ('next' as const) : undefined;
    const shown = this.o.caption ? this.o.caption(sentence) : sentence;
    const voiced = this.o.voiceText ? this.o.voiceText(sentence) || sentence : sentence;
    const n = this.count++;
    this.wakeUp();
    // PCM for both: the browser plays it, and the room gets it in pieces as it is made (a fallback needs no second voicing).
    const saidAt = Date.now();
    const audio = this.voice(voiced, 'pcm', sentence, gesture);
    this.chain = this.chain.then(() => this.speak(n, gesture, audio, board, shown, saidAt)).catch((error) => this.o.onSpeechError?.(error));
  }

  // 9 Dec 2026 (the streaming lesson's 25 s silence): our voice makes ONE sentence at a time per call, and a sentence's turn ends
  // only when its stream is read to the end or cancelled (ourVoice.ts callQueue; a stream left open holds the call for its 20 s
  // cap). A reply stopped by a barge-in left its later sentences' streams open: nothing read them and nothing cancelled them, so
  // the NEXT reply's voice waited 20 s (lms-test, 10:38 AM UTC: six voice requests of one call released together after 20 s). So
  // no voice is asked once the reply is stopped, and every stream this reply will not speak is cancelled at once.
  private voice(sentence: string, format: SpeechFormat, plain: string, gesture?: Gesture): Promise<ReadableStream<Uint8Array> | null> {
    return (this.halted || this.o.closed() ? Promise.resolve(null) : this.o.synthesize(sentence, format, plain, gesture)).catch((error) => {
      this.o.onSpeechError?.(error);
      return null;
    });
  }

  /** `p`, with {wait: 'voice', s: n} keep-alive lines on the reply stream while it is not settled (WAIT_FIRST_MS, then every
   *  WAIT_EVERY_MS). */
  private async waiting<T>(p: Promise<T>, n: number, closed: () => boolean): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (ms: number) => {
      timer = setTimeout(() => {
        if (closed()) return;
        this.o.write({ wait: 'voice', s: n });
        tick(WAIT_EVERY_MS);
      }, ms);
    };
    tick(WAIT_FIRST_MS);
    try {
      return await p;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The reply has no more sentences: everything is spoken, then the room gets the reply's end (final). */
  async end(): Promise<void> {
    this.ended = true;
    this.wakeUp();
    await this.chain;
    const av = this.avatar;
    if (!av || !this.avatarSent || this.halted || this.o.closed()) return;
    try {
      const seq = await av.nextSeq();
      if (seq === null) return;
      await speakSentence(av.gw, { room: av.room, seq, audio: pcmToWav(Buffer.alloc(FINAL_MARK_BYTES)), mime: 'audio/wav', final: true }, av.timeoutMs);
    } catch (error) {
      // Nothing is left to speak: the reply's end only marks it in the room's log.
      this.o.onSpeechError?.(error);
    }
  }

  private async speak(n: number, gesture: Gesture | undefined, voiced: Promise<ReadableStream<Uint8Array> | null>, board: 'next' | undefined, shown: string, saidAt: number = Date.now()): Promise<void> {
    const { write } = this.o;
    const closed = () => this.halted || this.o.closed();
    if (closed()) { dropVoice(voiced); return; }
    const sayLine = { say: shown, s: n, ...(gesture ? { gesture } : {}), ...(board ? { board } : {}) };
    // The browser's own voice: the sentence is announced before its audio is awaited (as before), so the caption and the wait lines follow it.
    let announced = false;
    if (!this.avatar) { write(sayLine); announced = true; }
    const stream = await this.waiting(voiced, n, closed);
    if (closed()) { dropVoice(voiced); return; }
    const voiceAt = stream ? Date.now() : null;
    const reader = stream?.getReader();
    const stopReading = () => { void reader?.cancel().catch(() => undefined); };
    // The sentence's audio so far (kept whole: a fallback speaks it from its start), and the part not yet sent to the room.
    const all: Buffer[] = [];
    let unsent: Buffer[] = [];
    let unsentBytes = 0;
    let done = !reader;
    let more: () => void = () => undefined;
    const reading = reader
      ? (async () => {
          try {
            while (!closed()) {
              const { done: end, value } = await this.waiting(reader.read(), n, closed);
              if (end) break;
              if (!value?.length) continue;
              const b = Buffer.from(value);
              all.push(b);
              unsent.push(b);
              unsentBytes += b.length;
              more();
            }
          } catch (error) {
            this.o.onSpeechError?.(error);
          } finally {
            done = true;
            more();
            if (closed()) void reader.cancel().catch(() => undefined);
          }
        })()
      : Promise.resolve();
    const until = (ok: () => boolean) => new Promise<void>((resolve) => {
      if (ok()) return resolve();
      more = () => { if (ok()) { more = () => undefined; resolve(); } };
    });

    if (this.avatar && reader) {
      const av = this.avatar;
      let sentBytes = 0;
      let pieces = 0;
      let ackSeconds = 0;
      let carry = Buffer.alloc(0); // an odd byte, or the part after a quiet cut
      try {
        for (;;) {
          const want = pieces === 0 ? FIRST_PIECE_S * PCM_BYTES_PER_S : NEXT_PIECE_S * PCM_BYTES_PER_S;
          // The sentence's real length so far is known by the bytes; each piece is posted as soon as there is enough (or it ended).
          await until(() => closed() || done || carry.length + unsentBytes >= want);
          if (closed()) { stopReading(); return; }
          const buf = Buffer.concat([carry, ...unsent]);
          unsent = [];
          unsentBytes = 0;
          if (!buf.length && done) break;
          let cut = buf.length - (buf.length % 2);
          if (!done) cut = Math.min(quietCut(buf), MAX_PIECE_S * PCM_BYTES_PER_S);
          else if (cut > MAX_PIECE_S * PCM_BYTES_PER_S) cut = MAX_PIECE_S * PCM_BYTES_PER_S;
          let piece = buf.subarray(0, cut);
          carry = Buffer.from(buf.subarray(cut));
          const last = done && !carry.length;
          if (!piece.length) { if (last) break; continue; }
          if (piece.length < MIN_PIECE_BYTES) piece = Buffer.concat([piece, Buffer.alloc(MIN_PIECE_BYTES - piece.length)]);
          const readyAt = Date.now();
          const seq = await av.nextSeq();
          if (seq === null) {
            this.halted = true;
            stopReading();
            return;
          }
          const first = pieces === 0;
          const ack = await speakSentence(av.gw, { room: av.room, seq, audio: pcmToWav(piece), mime: 'audio/wav', gesture, ...(first ? { text: shown } : {}) }, av.timeoutMs);
          pieces++;
          sentBytes += piece.length;
          this.avatarSent++;
          this.firstAudioAt ??= Date.now();
          ackSeconds += ack.duration_s && ack.duration_s > 0 ? ack.duration_s : piece.length / PCM_BYTES_PER_S;
          try {
            av.onPiece?.({ sentence: n, seq, bytes: piece.length, first, last, saidMs: saidAt - this.started, voiceMs: voiceAt === null ? null : voiceAt - this.started, readyMs: readyAt - this.started, ackMs: Date.now() - this.started });
          } catch { /* timing only */ }
          if (first && !closed()) {
            // A whole sentence in one piece: its real length; else a first guess, corrected with {avatar_s} once it is all sent.
            const seconds = last ? round2(ackSeconds) : round2(Math.max(sentBytes / PCM_BYTES_PER_S, estimateSeconds(shown)));
            write({ say: shown, s: n, ...(gesture ? { gesture } : {}), ...(board ? { board } : {}), avatar: seconds });
          }
          if (last) break;
        }
        if (closed()) { stopReading(); return; }
        if (pieces > 1) write({ avatar_s: round2(ackSeconds), s: n });
        if (pieces) {
          write({ said: n });
          this.o.afterSentence?.();
          return;
        }
        // No audio at all (speech cap, voice failed): as before, the sentence is captioned and ends.
      } catch (error) {
        this.avatar = null;
        const reason = error instanceof GatewayError ? error.reason : 'error';
        av.onFallback({ reason, status: error instanceof GatewayError ? error.status ?? null : null, sentence: n, sent: this.avatarSent });
        // Timed out, or part of this sentence is already in the room: the room might still play it, so it is stopped (never two voices).
        const stop = reason === 'timeout' || pieces > 0;
        if (stop) void interruptRoom(av.gw, av.room).catch(() => undefined);
        if (!closed()) write({ avatar: 'fallback', ...(stop ? { stopped: true } : {}) });
        if (closed()) { stopReading(); return; }
      }
    }
    // Spoken here (no room, or it failed): the sentence's audio from its start, then the rest as it comes.
    if (!announced) write(sayLine);
    let at = 0;
    const flush = () => {
      while (at < all.length && !closed()) {
        this.firstAudioAt ??= Date.now();
        write({ audio: all[at++].toString('base64'), s: n });
      }
    };
    while (!closed()) {
      flush();
      if (done) { flush(); break; }
      await until(() => closed() || done || at < all.length);
    }
    if (closed()) stopReading();
    await reading;
    if (!closed()) write({ said: n });
    this.o.afterSentence?.();
  }
}

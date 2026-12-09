// The live call's inline speech (avatar.controller.ts streamAvatarAnswer, X-Enara-Speech: inline): each spoken sentence is
// voiced as soon as it is complete and written to the reply stream in order: {say, s, gesture?}, its audio as base64 {audio, s}
// lines (16 kHz 16-bit mono PCM), then {said: s}.
//
// avatarLiveTutor (CONTRACT_AVATAR_LIVE_TUTOR.md): while the browser watches the call's avatar room, a sentence's whole audio and
// its gesture go to the room instead (POST /api/speak with the session's next seq), and the
// browser gets {say, s, gesture?, avatar: seconds} and {said} with no audio, so it never plays a second voice. The room's audio is
// MP3 (ElevenLabs mp3_22050_32: a smaller upload than WAV).
// Latency fix (owner, 9 Dec 2026, Part 1): a sentence is sent as soon as its audio is ready. It no longer waits for the next
// sentence to learn whether it is the reply's last (0.2-1 s on every reply): the reply's end goes to the room as its own short
// piece (0.1 s of silence, final: true) after the last sentence. A gateway error or
// a wait over 2 s: the reply falls back to the local voice from that sentence on ({avatar: 'fallback'} once, then the usual
// lines); after a time-out the room is told to stop, since it might still play the sentence late. After a barge-in (the call's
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
  /** Called once, when this reply falls back to the local voice. */
  onFallback(info: { reason: GatewayError['reason'] | 'error'; status: number | null; sentence: number; sent: number }): void;
  timeoutMs?: number;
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

const AUDIO_LINE_BYTES = 8192;
// While a sentence waits for its audio (our voice's GPU container cold-starts in about 2 minutes), the reply stream would carry no
// bytes, and a proxy or client cuts an idle response (lms-test check, 6 Dec 2026: "terminated" after about 2 minutes). So a
// {wait: 'voice', s} line goes out after WAIT_FIRST_MS and then every WAIT_EVERY_MS until the audio comes; the browser shows
// "the teacher is getting ready" on it and ignores it otherwise.
export const WAIT_FIRST_MS = 1_500;
export const WAIT_EVERY_MS = 10_000;
export type SpeechFormat = 'pcm' | 'mp3';
const MP3_BITS_PER_SECOND = 32_000; // ElevenLabs mp3_22050_32
/** The reply's end for the room: 0.1 s of 16 kHz silence (the card drops audio under 800 samples) with final: true. */
export const FINAL_MARK_BYTES = 3_200;


async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value?.length) parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

export class LiveSpeech {
  private chain: Promise<void> = Promise.resolve();
  private count = 0;
  private ended = false;
  private halted = false;
  // Sentences voiced as MP3 for the room and not spoken yet: after a fallback each is voiced again as PCM straight away (in parallel).
  private pendingMp3 = new Map<number, { sentence: string; plain: string; gesture?: Gesture; pcm?: Promise<ReadableStream<Uint8Array> | null> }>();
  private wakeUp: () => void = () => undefined;
  private avatar: LiveSpeechAvatar | null;
  readonly avatarReply: boolean;
  /** Sentences the avatar room took, and when the first sentence's audio was ready (sent or accepted). */
  avatarSent = 0;
  firstAudioAt?: number;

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

  /** Wakes a sentence waiting to learn whether it is the last (call when the browser stops reading). */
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
    // The room takes MP3 (a smaller upload); the browser's own voice takes PCM.
    const format: SpeechFormat = this.avatar ? 'mp3' : 'pcm';
    const audio = this.voice(voiced, format, sentence, gesture);
    if (format === 'mp3') this.pendingMp3.set(n, { sentence: voiced, plain: sentence, gesture });
    this.chain = this.chain.then(() => this.speak(voiced, n, gesture, format, audio, board, shown)).catch((error) => this.o.onSpeechError?.(error));
  }

  private voice(sentence: string, format: SpeechFormat, plain: string, gesture?: Gesture): Promise<ReadableStream<Uint8Array> | null> {
    return (this.o.closed() ? Promise.resolve(null) : this.o.synthesize(sentence, format, plain, gesture)).catch((error) => {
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

  private async speak(sentence: string, n: number, gesture: Gesture | undefined, format: SpeechFormat, voiced: Promise<ReadableStream<Uint8Array> | null>, board?: 'next', shown: string = sentence): Promise<void> {
    const { write } = this.o;
    const closed = () => this.halted || this.o.closed();
    if (closed()) return;
    let audio = voiced;
    if (format === 'mp3') {
      const pending = this.pendingMp3.get(n);
      this.pendingMp3.delete(n);
      const stream = await this.waiting(audio, n, closed);
      const mp3 = stream ? await readAll(stream).catch((error) => { this.o.onSpeechError?.(error); return null; }) : null;
      if (closed()) return;
      if (this.avatar && mp3?.length) {
        const av = this.avatar;
        try {
          const seq = await av.nextSeq();
          if (seq === null) {
            this.halted = true;
            return;
          }
          const ack = await speakSentence(av.gw, { room: av.room, seq, audio: mp3, mime: 'audio/mpeg', gesture, text: shown }, av.timeoutMs);
          this.firstAudioAt ??= Date.now();
          this.avatarSent++;
          const seconds = Math.round((ack.duration_s && ack.duration_s > 0 ? ack.duration_s : (mp3.length * 8) / MP3_BITS_PER_SECOND) * 100) / 100;
          if (!closed()) write({ say: shown, s: n, ...(gesture ? { gesture } : {}), ...(board ? { board } : {}), avatar: seconds });
          if (!closed()) write({ said: n });
          this.o.afterSentence?.();
          return;
        } catch (error) {
          this.avatar = null;
          const reason = error instanceof GatewayError ? error.reason : 'error';
          av.onFallback({ reason, status: error instanceof GatewayError ? error.status ?? null : null, sentence: n, sent: this.avatarSent });
          // Timed out: the room might still play it late, so it is stopped (never two voices).
          if (reason === 'timeout') void interruptRoom(av.gw, av.room).catch(() => undefined);
          if (!closed()) write({ avatar: 'fallback', ...(reason === 'timeout' ? { stopped: true } : {}) });
          for (const p of this.pendingMp3.values()) p.pcm ??= this.voice(p.sentence, 'pcm', p.plain, p.gesture);
        }
      }
      if (closed()) return;
      // Spoken here after all (the room failed, or failed earlier in this reply): the browser plays PCM, so the sentence is voiced
      // again in that format (only the sentences of a reply that fell back; none when the speech cap was reached).
      audio = pending?.pcm ?? (mp3?.length ? this.voice(sentence, 'pcm', pending?.plain ?? sentence, gesture) : Promise.resolve(null));
    }
    write({ say: shown, s: n, ...(gesture ? { gesture } : {}), ...(board ? { board } : {}) });
    const stream = await this.waiting(audio, n, closed);
    if (stream) {
      const reader = stream.getReader();
      try {
        while (!closed()) {
          const { done, value } = await this.waiting(reader.read(), n, closed);
          if (done) break;
          if (!value?.length) continue;
          this.firstAudioAt ??= Date.now();
          write({ audio: Buffer.from(value).toString('base64'), s: n });
        }
      } catch (error) {
        this.o.onSpeechError?.(error);
      } finally {
        if (closed()) void reader.cancel().catch(() => undefined);
      }
    }
    if (!closed()) write({ said: n });
    this.o.afterSentence?.();
  }
}

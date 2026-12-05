// The live call's inline speech (avatar.controller.ts streamAvatarAnswer, X-Enara-Speech: inline): each spoken sentence is
// voiced as soon as it is complete and written to the reply stream in order: {say, s, gesture?}, its audio as base64 {audio, s}
// lines (16 kHz 16-bit mono PCM), then {said: s}.
//
// avatarLiveTutor (CONTRACT_AVATAR_LIVE_TUTOR.md): while the browser watches the call's avatar room, a sentence's whole audio and
// its gesture go to the room instead (POST /api/speak with the session's next seq, `final` on the reply's last sentence), and the
// browser gets {say, s, gesture?, avatar: seconds} and {said} with no audio, so it never plays a second voice. A gateway error or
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
  /** The sentence's TTS audio (16 kHz 16-bit mono PCM), or null (speech cap reached, voice failed). */
  synthesize(sentence: string): Promise<ReadableStream<Uint8Array> | null>;
  /** The sentence's final gesture (avatarGestures), from the sentence as written. */
  gesture?(written: string): Gesture | null | undefined;
  avatar?: LiveSpeechAvatar | null;
  /** After each sentence's {said}. */
  afterSentence?(): void;
  onSpeechError?(error: unknown): void;
}

const AUDIO_LINE_BYTES = 8192;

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
    const n = this.count++;
    this.wakeUp();
    const audio = (this.o.closed() ? Promise.resolve(null) : this.o.synthesize(sentence)).catch((error) => {
      this.o.onSpeechError?.(error);
      return null;
    });
    this.chain = this.chain.then(() => this.speak(sentence, n, gesture, audio)).catch((error) => this.o.onSpeechError?.(error));
  }

  /** The reply has no more sentences: the last one is sent as `final`, then everything is spoken. */
  async end(): Promise<void> {
    this.ended = true;
    this.wakeUp();
    await this.chain;
  }

  private async speak(sentence: string, n: number, gesture: Gesture | undefined, audio: Promise<ReadableStream<Uint8Array> | null>): Promise<void> {
    const { write } = this.o;
    const closed = () => this.halted || this.o.closed();
    if (closed()) return;
    let pcm: Buffer | null = null;
    let audioTaken = false;
    if (this.avatar) {
      audioTaken = true;
      const stream = await audio;
      pcm = stream ? await readAll(stream).catch((error) => { this.o.onSpeechError?.(error); return null; }) : null;
      if (closed()) return;
      if (pcm?.length) {
        // `final` marks the reply's last sentence: wait until the next sentence exists or the reply has ended.
        while (!this.ended && !closed() && this.count === n + 1) await new Promise<void>((resolve) => { this.wakeUp = resolve; });
        if (closed()) return;
        const final = this.ended && this.count === n + 1;
        const av = this.avatar;
        try {
          const seq = await av.nextSeq();
          if (seq === null) {
            this.halted = true;
            return;
          }
          const ack = await speakSentence(av.gw, { room: av.room, seq, wav: pcmToWav(pcm), gesture, text: sentence, final }, av.timeoutMs);
          this.firstAudioAt ??= Date.now();
          this.avatarSent++;
          const seconds = Math.round((ack.duration_s && ack.duration_s > 0 ? ack.duration_s : pcm.length / 32000) * 100) / 100;
          if (!closed()) write({ say: sentence, s: n, ...(gesture ? { gesture } : {}), avatar: seconds });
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
        }
      }
    }
    if (closed()) return;
    write({ say: sentence, s: n, ...(gesture ? { gesture } : {}) });
    if (pcm?.length) {
      this.firstAudioAt ??= Date.now();
      for (let i = 0; i < pcm.length && !closed(); i += AUDIO_LINE_BYTES) write({ audio: pcm.subarray(i, i + AUDIO_LINE_BYTES).toString('base64'), s: n });
    }
    const stream = audioTaken ? null : await audio;
    if (stream) {
      const reader = stream.getReader();
      try {
        while (!closed()) {
          const { done, value } = await reader.read();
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

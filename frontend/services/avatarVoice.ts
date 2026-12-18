import { QUICK_CLOSE_MS, transcriptionReconnectDelayMs } from './retryPolicy';
import { CommitStrategy, RealtimeEvents, Scribe, type RealtimeConnection } from '@elevenlabs/client';
import { avatarFetch } from './apiService';
import { markRelayDown, relayBase, relayWsBase } from './relay';
import { connectOurListen, type OurListenConnection } from './ourListen';
import { stripMarkdownForSpeech } from './speechText';

import { isEcho, isOffLanguage, isRepeatUtterance, joinContinued, type SentTurn, languageOfText, REPEAT_WINDOW_MS, toVoiceLanguage, voiceWords as words, type VoiceLanguage } from './voiceText';

export { SentenceSplitter } from './sentenceSplitter';
export { languageOfText, type VoiceLanguage } from './voiceText';

// ElevenLabs voice for the live avatar (used when the backend reports
// speech: 'elevenlabs'). The microphone streams straight to ElevenLabs
// real-time transcription, which ends each sentence on silence and detects its
// language; the tutor's reply is spoken by ElevenLabs as 16 kHz PCM, paced to
// real time into Anam, which only lip-syncs. The student can talk over the
// avatar to interrupt it.

// Minimal shape of Anam's AgentAudioInputStream.
// ourVoice: the call speaks in ENARA's own voice but this server has no listening yet (no ElevenLabs; our own listening comes later).
// The lesson goes on with written answers instead of failing as a microphone problem.
export class TranscriptionUnavailableError extends Error {
  constructor() {
    super('Voice transcription is not available on this server');
    this.name = 'TranscriptionUnavailableError';
  }
}

export interface AudioSink {
  sendAudioChunk(chunk: Uint8Array): void;
  endSequence(): void;
}

export interface VoiceCallbacks {
  onUtterance(text: string, language: VoiceLanguage): void;
  // Live text while the student is still talking.
  onHearing?(text: string): void;
  // The student talked over the avatar: stop its current speech.
  onInterrupt?(): void;
  // A sentence's audio starts playing now (its spoken words: liveCaptions).
  onSpeaking?(text: string): void;
  // Speech that came back in neither English nor Arabic: ask again, don't answer it.
  onNotCaught?(): void;
  // ENARA's voice was refused (account blocked or out of credit): the call
  // switches to the video tutor's own voice.
  onVoiceUnavailable?(): void;
  onError(message: string): void;
  // ourListen with no ElevenLabs on the server: true while ENARA's own listening is still coming up (cold start or a dropped
  // connection being opened again), false once it hears the learner.
  onListenWaiting?(waiting: boolean): void;
}

const PCM_BYTES_PER_SECOND = 16000 * 2;
// ourListen: how long ENARA's own listening may take to be live before ElevenLabs listens instead (a cold service takes ~25 s; it
// then takes over by itself once it is up, or is given up after OUR_PENDING_MS).
export const OUR_READY_MS = 3500;
export const OUR_PENDING_MS = 90_000;
// Anam plays passthrough audio quietly; lift ElevenLabs' level (about -21 dBFS RMS).
const OUTPUT_GAIN = 2.2;

function amplify(pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(pcm.length);
  const input = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const view = new DataView(out.buffer);
  for (let i = 0; i < pcm.length; i += 2) {
    const v = Math.round(input.getInt16(i, true) * OUTPUT_GAIN);
    view.setInt16(i, Math.max(-32768, Math.min(32767, v)), true);
  }
  return out;
}

const remoteMs = (seconds: number): number => Math.max(0, Math.min(60, Number.isFinite(seconds) ? seconds : 0)) * 1000;

export class AvatarVoice {
  private connection: RealtimeConnection | OurListenConnection | null = null;
  // ourListen: 'try' until the server says which listening to use; 'none' when it offers only ElevenLabs (switch off); 'live'
  // while ours listens; 'pending' while ours is still coming up (cold: ElevenLabs listens meanwhile when the server has it);
  // 'failed' for the rest of the call once ours failed (ElevenLabs only, asked with ?fallback=1).
  private ours: 'try' | 'none' | 'pending' | 'live' | 'failed' = 'try';
  private oursPending: OurListenConnection | null = null;
  // No ElevenLabs on this server (the token answer says fallback: false): ours is the only listening, so it is never given up;
  // while it is not live the learner sees "getting ready" (onListenWaiting) and it is opened again until it is.
  private oursOnly = false;
  private oursRetries = 0;
  private waiting = false;
  private rotating = false;
  private stopped = false;
  // Reconnect guard (see transcriptionReconnectDelayMs): quick closes in a row,
  // and whether the provider refused us for good (quota, authentication).
  private quickCloses = 0;
  private fatal = false;
  private playback: Promise<void> = Promise.resolve();
  // Bumped on interrupt: queued and playing audio from older turns is dropped.
  private generation = 0;
  private speakSeq = 0;
  private spokenText = '';
  // The avatar's recent words, and until when they may still echo back: Anam
  // plays audio a second or two after we send it, and the room carries it.
  private recentSpoken: string[] = [];
  private echoUntil = 0;
  // Sentences already passed on, so the same words reported twice are answered once.
  private recentHeard: { text: string; at: number }[] = [];
  // liveMute: the learner turned the microphone off. No transcription session
  // is open meanwhile (nothing is sent), and none reconnects until it is on again.
  private micMuted = false;
  // avatarLiveTutor: sentences the avatar room speaks (its own audio track) take their time in the queue without
  // playing anything here; cancelRemote() ends those waits (the room stopped, or the teacher left).
  private remoteEpoch = 0;
  // Accessibility (extraWaitSeconds, set by the teacher): a finished sentence is held this long before the tutor answers, so a
  // student who pauses mid-thought can carry on; more words in that time join it, and hearing them again restarts the wait.
  private extraWaitMs = 0;
  private held: { text: string; language: VoiceLanguage } | null = null;
  private heldTimer: ReturnType<typeof setTimeout> | null = null;
  private remoteWake: (() => void) | null = null;
  private remoteLengths = new Map<number, { ms: number; reschedule?: () => void }>();

  // liveJoinSpeech (voiceText.ts joinContinued): the last turn sent to the tutor, and whether the tutor has started to say
  // anything since. Off (the default): every finished sentence is a turn of its own, as before.
  private joinSpeech = false;
  private lastSent: SentTurn | null = null;
  private spokeSinceSent = false;

  constructor(
    private readonly sessionId: string,
    private readonly sink: AudioSink,
    private readonly callbacks: VoiceCallbacks,
  ) {}

  /** liveJoinSpeech: the server's switch for this call. */
  setJoinSpeech(on: boolean): void {
    this.joinSpeech = on;
  }

  get isSpeaking(): boolean {
    return this.spokenText.length > 0;
  }

  private isOwnEcho(text: string): boolean {
    if (!this.isSpeaking && performance.now() > this.echoUntil) return false;
    return isEcho(text, [...this.recentSpoken, this.spokenText].join(' '));
  }

  get isMicMuted(): boolean {
    return this.micMuted;
  }

  // liveMute: microphone off closes the transcription session (the tutor hears
  // nothing, and no audio leaves the browser); on opens a new one.
  setMicMuted(muted: boolean): void {
    if (muted === this.micMuted) return;
    this.micMuted = muted;
    if (muted) {
      const connection = this.connection;
      this.connection = null;
      this.dropPendingOurs();
      try {
        connection?.close();
      } catch {
        // already closed
      }
      return;
    }
    if (!this.stopped && !this.connection) {
      this.quickCloses = 0;
      void this.startListening().catch((e) => {
        if (!(e instanceof TranscriptionUnavailableError)) this.callbacks.onError('Voice transcription stopped.');
      });
    }
  }

  async startListening(): Promise<void> {
    if (this.stopped || this.micMuted) return;
    if (this.ours === 'live' && this.connection) return;
    if (this.oursOnly && this.oursPending) return; // ours is still coming up; nothing else to open
    // ourListen: ask for ours unless it failed in this call (or is still coming up): ?fallback=1 is ElevenLabs.
    const fallback = !this.oursOnly && (this.ours === 'pending' || this.ours === 'failed');
    const res = await avatarFetch(`/session/${this.sessionId}/stt-token${fallback ? '?fallback=1' : ''}`, { method: 'POST' });
    if (res.status === 503) {
      const code = await res.json().then((d: { error?: { code?: string } }) => d?.error?.code, () => undefined);
      if (code === 'STT_UNAVAILABLE') throw new TranscriptionUnavailableError();
    }
    if (!res.ok) throw new Error(`Transcription token failed (${res.status})`);
    const body = await res.json();
    if (body.provider === 'enara' && typeof body.url === 'string') {
      this.oursOnly = body.fallback === false;
      if (this.stopped || this.micMuted) return;
      if (await this.startOurs(body.url)) return;
      // Not live in time. With ElevenLabs on this server it listens now; without, ours keeps coming up (the call goes on meanwhile:
      // the tutor opens and the learner can write).
      if (this.oursOnly) return;
      return this.startListening();
    }
    if (this.ours === 'try') this.ours = 'none';
    const { token, model_id } = body;
    // Through Enara's relay when it answers; directly otherwise.
    const relay = await relayBase();
    // Turned off while the token was on its way (or ours took over meanwhile): open nothing.
    if (this.stopped || this.micMuted || (this.ours === 'live' && this.connection)) return;

    const connection = Scribe.connect({
      ...(relay ? { baseUri: `${relayWsBase(relay)}/s` } : {}),
      token,
      modelId: model_id,
      commitStrategy: CommitStrategy.VAD,
      vadSilenceThresholdSecs: 0.6,
      includeLanguageDetection: true,
      includeTimestamps: true,
      microphone: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.connection = connection;

    connection.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (msg) => {
      // Live text only from the current session (an old one may still be closing).
      if (connection !== this.connection) return;
      const text = msg.text?.trim();
      if (this.micMuted) return;
      if (text && !this.isOwnEcho(text)) { this.restartHold(); this.callbacks.onHearing?.(text); }
    });
    connection.on(RealtimeEvents.COMMITTED_TRANSCRIPT_WITH_TIMESTAMPS, (msg) => {
      // A long transcription session leans on the language heard so far (real
      // English speech came back in Arabic letters after Arabic turns), so each
      // sentence gets a fresh one.
      if (this.heard(msg.text?.trim() || '', msg.language_code)) void this.rotate();
    });
    connection.on(RealtimeEvents.AUTH_ERROR, () => {
      this.fatal = true;
      this.callbacks.onError('Voice transcription was refused.');
    });
    connection.on(RealtimeEvents.QUOTA_EXCEEDED, () => {
      this.fatal = true;
      this.callbacks.onError('The voice quota has run out.');
    });
    const openedAt = performance.now();
    // Resolve once the session is live (or after 3 s), so a rotation only
    // closes the previous session when this one is already listening.
    let live = false;
    const started = new Promise<void>((resolve) => {
      connection.on(RealtimeEvents.SESSION_STARTED, () => {
        live = true;
        resolve();
      });
      setTimeout(resolve, 3000);
    });
    connection.on(RealtimeEvents.CLOSE, () => {
      // Never started through the relay: reconnect directly instead.
      if (relay && !live) markRelayDown();
      if (this.connection !== connection) return;
      this.connection = null;
      // Tokens and sessions are time-limited: reconnect while the call is open,
      // but never in a tight loop (each reconnect buys a new token).
      if (this.stopped || this.micMuted) return;
      this.quickCloses = performance.now() - openedAt < QUICK_CLOSE_MS ? this.quickCloses + 1 : 0;
      const delay = transcriptionReconnectDelayMs(this.quickCloses, this.fatal);
      if (delay === null) {
        if (!this.fatal) this.callbacks.onError('Voice transcription keeps dropping. Please try again later.');
        return;
      }
      setTimeout(
        () => void this.startListening().catch(() => this.callbacks.onError('Voice transcription stopped.')),
        delay,
      );
    });
    await started;
  }

  // One finished sentence from either listening. False when there was nothing to pass on (no new session needed).
  private heard(text: string, languageCode: string | null | undefined): boolean {
    // Microphone off: nothing said reaches the tutor (a closing session may still report).
    if (!text || this.micMuted) return false;
    // The mic hears the avatar too; never answer its own words.
    if (this.isOwnEcho(text)) return false;
    // The old and the new session overlap for a moment: one answer per sentence.
    const now = performance.now();
    if (isRepeatUtterance(text, this.recentHeard, now)) return false;
    this.recentHeard = [...this.recentHeard.filter((r) => now - r.at <= REPEAT_WINDOW_MS), { text, at: now }];
    if (isOffLanguage(text, languageCode)) {
      // Talking over the avatar in a misheard language isn't an interruption.
      if (!this.isSpeaking) this.callbacks.onNotCaught?.();
      return true;
    }
    // liveJoinSpeech: the tutor has not started to answer the sentence before this one: the same turn, carrying on.
    const out = this.joinSpeech ? joinContinued(text, this.lastSent, this.spokeSinceSent, now) : text;
    const carriesOn = out !== text;
    if (this.isSpeaking) {
      // Real speech over the avatar interrupts it; a stray word or two
      // (often the avatar's own voice, partly heard) doesn't. A sentence carrying on is never a stray word.
      if (!carriesOn && words(text).length < 3) return true;
      this.interrupt();
      this.callbacks.onInterrupt?.();
    }
    if (this.joinSpeech) {
      this.lastSent = { text: out, at: now };
      this.spokeSinceSent = false;
    }
    this.pass(out, toVoiceLanguage(languageCode, out));
    return true;
  }

  /** Accessibility: extra seconds to wait after the student stops before the tutor answers (0 = answer at once, as before). */
  setExtraWait(ms: number): void {
    this.extraWaitMs = Math.max(0, Math.min(10_000, Math.round(ms) || 0));
    if (!this.extraWaitMs) this.releaseHeld();
  }

  private pass(text: string, language: VoiceLanguage): void {
    if (!this.extraWaitMs) {
      this.callbacks.onUtterance(text, language);
      return;
    }
    this.held = this.held ? { text: `${this.held.text} ${text}`, language } : { text, language };
    this.restartHold();
  }

  private restartHold(): void {
    if (!this.held) return;
    if (this.heldTimer) clearTimeout(this.heldTimer);
    this.heldTimer = setTimeout(() => this.releaseHeld(), this.extraWaitMs);
  }

  private releaseHeld(): void {
    if (this.heldTimer) clearTimeout(this.heldTimer);
    this.heldTimer = null;
    const held = this.held;
    this.held = null;
    if (held && !this.stopped && !this.micMuted) this.callbacks.onUtterance(held.text, held.language);
  }

  // ourListen: ENARA's own listening on one socket for the whole call (no rotation: the service starts every sentence fresh).
  // Resolves true once it is live; false when it is not live within OUR_READY_MS (it may still take over later, see 'pending')
  // or fails to open (then ElevenLabs for the rest of the call).
  private startOurs(url: string): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      const timer = setTimeout(() => {
        this.ours = 'pending';
        this.oursPending = conn;
        if (this.oursOnly) {
          this.setWaiting(true);
        } else {
          giveUp = setTimeout(() => {
            if (this.oursPending !== conn) return;
            this.oursPending = null;
            this.ours = 'failed';
            conn.close();
          }, OUR_PENDING_MS);
        }
        done(false);
      }, OUR_READY_MS);
      const conn = connectOurListen(url, {
        onReady: () => {
          clearTimeout(timer);
          clearTimeout(giveUp);
          if (this.oursPending === conn) this.oursPending = null;
          if (this.stopped || this.micMuted) {
            conn.close();
            return;
          }
          // Late (cold start): it takes over from ElevenLabs.
          const old = this.connection;
          this.ours = 'live';
          this.connection = conn;
          this.quickCloses = 0;
          this.oursRetries = 0;
          this.setWaiting(false);
          try {
            if (old && old !== conn) old.close();
          } catch {
            // already closed
          }
          done(true);
        },
        onPartial: (text) => {
          if (conn !== this.connection || this.micMuted) return;
          if (!this.isOwnEcho(text)) { this.restartHold(); this.callbacks.onHearing?.(text); }
        },
        onFinal: (text) => {
          // The language is the text's own (the service's language setting is only a hint).
          if (conn === this.connection) this.heard(text.trim(), /[\u0600-\u06FF]/.test(text) ? 'ar' : 'en');
        },
        onClose: (live) => {
          clearTimeout(timer);
          clearTimeout(giveUp);
          if (this.oursPending === conn) this.oursPending = null;
          if (live) {
            if (this.connection !== conn) return;
            this.connection = null;
          }
          if (this.stopped) return done(false);
          if (this.micMuted) {
            // Closed because the microphone went off: ours again when it is on.
            if (!live) this.ours = 'try';
            return done(false);
          }
          if (this.oursOnly) {
            // The only listening: never given up. Open it again (a new address), a little later each time, up to every 10 s.
            this.ours = 'pending';
            this.setWaiting(true);
            const delay = Math.min(10_000, 1000 * 2 ** this.oursRetries++);
            setTimeout(() => this.listenAgain(), delay);
            return done(false);
          }
          if (!live) {
            // Never came up: ElevenLabs for the rest of this call.
            this.ours = 'failed';
            return done(false);
          }
          // Dropped mid-call: open again (a new address), on the same no-tight-loop rule as ElevenLabs.
          this.quickCloses += 1;
          const delay = transcriptionReconnectDelayMs(this.quickCloses, false);
          if (delay === null) {
            this.ours = 'failed';
            this.quickCloses = 0;
          }
          setTimeout(() => this.listenAgain(), delay ?? 0);
        },
      });
    });
  }

  private listenAgain(): void {
    void this.startListening().catch((e) => {
      if (e instanceof TranscriptionUnavailableError) return;
      // ourListen with no ElevenLabs: a failed token request is retried too (the learner keeps seeing "getting ready").
      if (this.oursOnly && !this.stopped && !this.micMuted) {
        setTimeout(() => this.listenAgain(), Math.min(10_000, 1000 * 2 ** this.oursRetries++));
        return;
      }
      this.callbacks.onError('Voice transcription stopped.');
    });
  }

  private setWaiting(waiting: boolean): void {
    if (waiting === this.waiting) return;
    this.waiting = waiting;
    this.callbacks.onListenWaiting?.(waiting);
  }

  /** ourListen with no ElevenLabs: our listening is still coming up (show "getting ready"; the learner can write meanwhile). */
  get waitingToListen(): boolean {
    return this.waiting;
  }

  private dropPendingOurs(): void {
    const pending = this.oursPending;
    this.oursPending = null;
    pending?.close();
  }

  // Opens the next transcription session before closing this one, so nothing
  // said in between is lost.
  private async rotate(): Promise<void> {
    if (this.stopped || this.rotating || this.micMuted || this.ours === 'live') return;
    this.rotating = true;
    const old = this.connection;
    try {
      await this.startListening();
      try {
        old?.close();
      } catch {
        // already closed
      }
    } catch {
      // Keep the current session if a new one can't open.
      if (old && !this.connection) this.connection = old;
    } finally {
      this.rotating = false;
    }
  }

  // Queues one sentence: its audio is fetched right away and played after the
  // sentences before it, so speech starts before the whole reply exists.
  // The voice follows the sentence's own script (Arabic letters -> Arabic).
  say(text: string): void {
    // Spoken words only: no Markdown symbols, citation markers or LaTeX.
    const clean = stripMarkdownForSpeech(text);
    if (!clean || this.stopped) return;
    const generation = this.generation;
    this.spokenText += ` ${clean}`;
    // seq: this sentence's place in the call, so the server speaks sentences asked together in this order.
    const audio = avatarFetch('/speak', {
      method: 'POST',
      body: { session_id: this.sessionId, text: clean, language: languageOfText(clean), seq: this.speakSeq++ },
    });
    this.playback = this.playback.then(() => this.play(audio, generation, clean)).catch(() => {});
  }

  // Queues one sentence whose audio the server sends inside the reply stream
  // (no /speak request): push its PCM chunks as they arrive, then end().
  sayInline(text: string): { push(chunk: Uint8Array): void; end(): void } {
    const clean = text.trim();
    const generation = this.generation;
    const queue = new ChunkQueue();
    if (!clean || this.stopped) {
      queue.end();
      return queue;
    }
    this.spokenText += ` ${clean}`;
    this.playback = this.playback.then(() => this.playChunks(queue.chunks(), generation, () => queue.end(), clean)).catch(() => {});
    return queue;
  }

  // avatarLiveTutor: a sentence the avatar room speaks for about `seconds`. Nothing is played here (never two voices), but it
  // counts as the tutor speaking: captions, talking over it (barge-in), echo filtering and the end of the turn all follow it.
  // `id` (the sentence's number in the reply): the room gets a sentence in pieces as it is voiced, so its first length is a guess;
  // remoteSeconds(id, seconds) gives the real one once the server knows it.
  sayRemote(text: string, seconds: number, id?: number): void {
    const clean = text.trim();
    if (!clean || this.stopped) return;
    const generation = this.generation;
    const remote = this.remoteEpoch;
    this.spokenText += ` ${clean}`;
    const length = { ms: remoteMs(seconds), reschedule: undefined as undefined | (() => void) };
    if (typeof id === 'number') this.remoteLengths.set(id, length);
    this.playback = this.playback
      .then(async () => {
        if (this.stopped || generation !== this.generation || remote !== this.remoteEpoch) return;
        try {
          this.spokeSinceSent = true;
          this.callbacks.onSpeaking?.(clean);
        } catch {
          // captions never stop the voice
        }
        await new Promise<void>((resolve) => {
          const started = performance.now();
          let timer: ReturnType<typeof setTimeout>;
          const done = () => {
            clearTimeout(timer);
            length.reschedule = undefined;
            if (this.remoteWake === done) this.remoteWake = null;
            resolve();
          };
          timer = setTimeout(done, length.ms);
          length.reschedule = () => {
            clearTimeout(timer);
            timer = setTimeout(done, Math.max(0, started + length.ms - performance.now()));
          };
          this.remoteWake = done;
        });
      })
      .catch(() => {})
      .finally(() => { if (typeof id === 'number' && this.remoteLengths.get(id) === length) this.remoteLengths.delete(id); });
  }

  // avatarLiveTutor: the real length of a room sentence sent in pieces (sayRemote's `id`).
  remoteSeconds(id: number, seconds: number): void {
    const length = this.remoteLengths.get(id);
    if (!length) return;
    length.ms = remoteMs(seconds);
    length.reschedule?.();
  }

  // avatarLiveTutor: the room's queued sentences will not be spoken (it was stopped, or the teacher left).
  cancelRemote(): void {
    this.remoteEpoch += 1;
    this.remoteWake?.();
  }

  // Resolves once everything queued has been spoken; then ends Anam's turn.
  async finishTurn(): Promise<void> {
    const generation = this.generation;
    await this.playback;
    if (this.stopped || generation !== this.generation) return;
    try {
      this.sink.endSequence();
    } catch {
      // session may have ended
    }
    this.rememberSpoken();
  }

  /** smartScreen: the learner sent a written answer: like talking over the tutor, it stops the current reply. */
  answerTyped(): void {
    this.lastSent = null; // a written answer is a turn of its own
    if (!this.isSpeaking) return;
    this.interrupt();
    this.callbacks.onInterrupt?.();
  }

  interrupt(): void {
    this.generation += 1;
    this.cancelRemote();
    this.playback = Promise.resolve();
    this.rememberSpoken();
    try {
      this.sink.endSequence();
    } catch {
      // best effort
    }
  }

  private rememberSpoken(): void {
    if (this.spokenText.trim()) this.recentSpoken = [...this.recentSpoken, this.spokenText].slice(-2);
    this.spokenText = '';
    this.echoUntil = performance.now() + 6000;
  }

  private async play(audio: Promise<Response>, generation: number, text: string): Promise<void> {
    const res = await audio;
    if (res.status === 503) {
      const body = await res.clone().json().catch(() => null);
      if (body?.error?.code === 'AVATAR_VOICE_UNAVAILABLE') this.callbacks.onVoiceUnavailable?.();
    }
    if (!res.ok || !res.body || this.stopped || generation !== this.generation) return;
    const reader = res.body.getReader();
    await this.playChunks(
      (async function* () {
        while (true) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      })(),
      generation,
      () => void reader.cancel().catch(() => {}),
      text,
    );
  }

  private async playChunks(source: AsyncIterable<Uint8Array>, generation: number, cancel: () => void, text = ''): Promise<void> {
    if (this.stopped || generation !== this.generation) {
      cancel();
      return;
    }
    // ElevenLabs returns audio faster than real time; sending it to Anam in one
    // burst desyncs the lip-sync, so chunks go out at the PCM's own playback rate.
    const iterator = source[Symbol.asyncIterator]();
    const started = performance.now();
    let sent = 0;
    let carry: Uint8Array | null = null;
    while (!this.stopped && generation === this.generation) {
      const { done, value } = await iterator.next();
      if (done) break;
      let chunk = value;
      if (carry) {
        chunk = new Uint8Array(carry.length + value.length);
        chunk.set(carry);
        chunk.set(value, carry.length);
        carry = null;
      }
      // Keep 16-bit samples whole across network chunks.
      if (chunk.length % 2) {
        carry = chunk.slice(-1);
        chunk = chunk.slice(0, -1);
      }
      if (!chunk.length) continue;
      const wait = (sent / PCM_BYTES_PER_SECOND) * 1000 - (performance.now() - started);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (generation !== this.generation) break;
      try {
        this.sink.sendAudioChunk(amplify(chunk));
      } catch {
        cancel();
        return;
      }
      if (sent === 0 && text) {
        try {
          this.spokeSinceSent = true;
          this.callbacks.onSpeaking?.(text);
        } catch {
          // captions never stop the voice
        }
      }
      sent += chunk.length;
    }
    if (generation !== this.generation || this.stopped) cancel();
  }

  stop(): void {
    this.stopped = true;
    if (this.heldTimer) clearTimeout(this.heldTimer);
    this.heldTimer = null;
    this.held = null;
    this.generation += 1;
    const connection = this.connection;
    this.connection = null;
    this.dropPendingOurs();
    try {
      connection?.close();
    } catch {
      // best effort
    }
  }
}

// Audio chunks for one inline sentence, readable once, in arrival order.
class ChunkQueue {
  private items: Uint8Array[] = [];
  private done = false;
  private wake: (() => void) | null = null;

  push(chunk: Uint8Array): void {
    if (this.done || !chunk.length) return;
    this.items.push(chunk);
    this.wake?.();
  }

  end(): void {
    this.done = true;
    this.wake?.();
  }

  async *chunks(): AsyncGenerator<Uint8Array> {
    while (true) {
      if (this.items.length) {
        yield this.items.shift()!;
        continue;
      }
      if (this.done) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = null;
    }
  }
}

// ourListen (owner, 6 Dec 2026: "اعتمد ميتا"): ENARA's own listening for the live tutor (Meta Omnilingual on Modal,
// deploy/modal/enara-listen). The microphone is captured here, turned into 16 kHz 16-bit mono PCM in 20 ms frames and streamed over
// one websocket to the address the server minted for this call (backend/src/services/ourListen.ts). The service finds the end of
// each sentence itself and sends {"type":"ready"} once, then {"type":"partial"|"final","text"} per sentence.
// AvatarVoice uses it when the server answers stt-token with provider 'enara', and falls back to ElevenLabs when it is not live in time.

export interface OurListenHandlers {
  onReady(): void;
  onPartial(text: string): void;
  onFinal(text: string): void;
  // The socket closed (or never opened); `live` says whether 'ready' had come.
  onClose(live: boolean): void;
}

export interface OurListenConnection {
  close(): void;
}

const TARGET_RATE = 16000;
const FRAME = 320; // 20 ms at 16 kHz

// Runs in the audio thread: averages the microphone's samples down to 16 kHz and posts 20 ms Int16 frames.
const WORKLET = `
class EnaraPcm16 extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / ${TARGET_RATE}; this.acc = 0; this.n = 0; this.pos = 0; this.buf = new Int16Array(${FRAME}); this.i = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let k = 0; k < ch.length; k++) {
      this.acc += ch[k]; this.n++; this.pos++;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const v = Math.max(-1, Math.min(1, this.acc / this.n));
        this.acc = 0; this.n = 0;
        this.buf[this.i++] = v < 0 ? v * 32768 : v * 32767;
        if (this.i === ${FRAME}) { this.port.postMessage(this.buf.buffer, [this.buf.buffer]); this.buf = new Int16Array(${FRAME}); this.i = 0; }
      }
    }
    return true;
  }
}
registerProcessor('enara-pcm16', EnaraPcm16);
`;

/** Same downsampling as the worklet, for browsers without AudioWorklet (ScriptProcessor). Exported for tests. */
export function downsampler(inputRate: number, emit: (frame: ArrayBuffer) => void): (samples: Float32Array) => void {
  const ratio = inputRate / TARGET_RATE;
  let acc = 0, n = 0, pos = 0, i = 0;
  let buf = new Int16Array(FRAME);
  return (samples) => {
    for (let k = 0; k < samples.length; k++) {
      acc += samples[k]; n++; pos++;
      if (pos >= ratio) {
        pos -= ratio;
        const v = Math.max(-1, Math.min(1, acc / n));
        acc = 0; n = 0;
        buf[i++] = v < 0 ? v * 32768 : v * 32767;
        if (i === FRAME) { emit(buf.buffer); buf = new Int16Array(FRAME); i = 0; }
      }
    }
  };
}

type Ctx = AudioContext & { audioWorklet?: AudioWorklet };

async function captureMicrophone(send: (frame: ArrayBuffer) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const AC: typeof AudioContext = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx: Ctx = new AC();
  try { await ctx.resume(); } catch { /* resumes on the next gesture */ }
  const source = ctx.createMediaStreamSource(stream);
  let node: AudioNode;
  try {
    if (!ctx.audioWorklet) throw new Error('no AudioWorklet');
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    const w = new AudioWorkletNode(ctx, 'enara-pcm16');
    w.port.onmessage = (e: MessageEvent<ArrayBuffer>) => send(e.data);
    node = w;
  } catch {
    const sp = ctx.createScriptProcessor(4096, 1, 1);
    const push = downsampler(ctx.sampleRate, send);
    sp.onaudioprocess = (e) => push(e.inputBuffer.getChannelData(0));
    node = sp;
  }
  source.connect(node);
  // Pulled by the graph but silent: a zero-gain sink (nothing is played back).
  const mute = ctx.createGain();
  mute.gain.value = 0;
  node.connect(mute);
  mute.connect(ctx.destination);
  return () => {
    try { source.disconnect(); node.disconnect(); mute.disconnect(); } catch { /* already */ }
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => undefined);
  };
}

/** Opens the socket and the microphone. Audio flows only once the service says 'ready'. */
export function connectOurListen(url: string, h: OurListenHandlers, capture = captureMicrophone): OurListenConnection {
  let closed = false;
  let live = false;
  let release: (() => void) | null = null;
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const finish = () => {
    if (closed) return;
    closed = true;
    release?.();
    release = null;
    try { ws.close(); } catch { /* already */ }
    h.onClose(live);
  };
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return;
    let m: { type?: string; text?: string };
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'ready' && !live) {
      capture((frame) => { if (ws.readyState === WebSocket.OPEN) ws.send(frame); })
        .then((stop) => {
          if (closed) { stop(); return; }
          release = stop;
          live = true;
          h.onReady();
        })
        .catch(() => finish());
    } else if (m.type === 'partial' && m.text) {
      h.onPartial(m.text);
    } else if (m.type === 'final' && m.text) {
      h.onFinal(m.text);
    }
  };
  ws.onclose = finish;
  ws.onerror = finish;
  return { close: finish };
}

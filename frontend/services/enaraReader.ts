// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md): Read aloud in ENARA's voice. The text is read sentence by sentence;
// the sentence being read is highlighted in the reader bar, with play/pause, back, next and repeat. Each sentence's audio comes from
// POST /api/me/accessibility/speech (ENARA's own tutor voice, cached on the server so a lesson is never paid for twice); when that
// fails (the voice is asleep or unavailable, the daily allowance is used, the network), that sentence is read with the device's
// voice (browser speechSynthesis), and the device voice keeps reading for a minute before ENARA's voice is tried again.
import { useEffect, useState } from 'react';
import { apiUrl, getToken } from './apiService';

const ARABIC = /[\u0600-\u06FF]/;
const MAX_SENTENCE = 300;

/** Plain text for reading: no tags, Markdown marks or links. */
export function plainForReading(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`#>|~]/g, ' ')
    .replace(/[ \t]+/g, ' ');
}

/** The sentences of a text, in order: split after . ! ? ؟ … and at line breaks; a long sentence is cut at a comma or a space. */
export function splitSentences(text: string, max = MAX_SENTENCE): string[] {
  const out: string[] = [];
  for (const line of plainForReading(text).split(/\n+/)) {
    const parts = line.match(/[^.!?؟…。]+[.!?؟…。]*["'”’)\]]*\s*|[.!?؟…。]+\s*/g) ?? [];
    for (const raw of parts) {
      let s = raw.replace(/\s+/g, ' ').trim();
      if (!s || !/[\p{L}\p{N}]/u.test(s)) continue;
      while (s.length > max) {
        const cut = Math.max(s.lastIndexOf('،', max), s.lastIndexOf(',', max), s.lastIndexOf(' ', max));
        const at = cut > max / 3 ? cut + 1 : max;
        out.push(s.slice(0, at).trim());
        s = s.slice(at).trim();
      }
      if (s) out.push(s);
    }
  }
  return out;
}

export const langOf = (text: string): 'ar' | 'en' => (ARABIC.test(text) ? 'ar' : 'en');

export interface ReaderState {
  open: boolean;
  sentences: string[];
  index: number;
  playing: boolean;
  /** Who is reading the current sentence. */
  source: 'enara' | 'device' | null;
}

const CLOSED: ReaderState = { open: false, sentences: [], index: 0, playing: false, source: null };
let state: ReaderState = CLOSED;
const listeners = new Set<(s: ReaderState) => void>();
function set(next: Partial<ReaderState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l(state));
}
export const readerState = (): ReaderState => state;

let useEnaraVoice = false;
/** Whether ENARA's voice is asked first (the student's enaraVoice setting); otherwise the device's voice reads. */
export function setReaderVoice(enara: boolean): void {
  useEnaraVoice = enara;
}

// One reading at a time: every callback checks it still belongs to the current run.
let run = 0;
let audio: HTMLAudioElement | null = null;
let deviceTimer: ReturnType<typeof setTimeout> | undefined;
let enaraDownUntil = 0;
const ENARA_DOWN_MS = 60_000;
const audioCache = new Map<string, Promise<string | null>>();

function fetchSentence(text: string): Promise<string | null> {
  const lang = langOf(text);
  const key = `${lang}|${text}`;
  let p = audioCache.get(key);
  if (!p) {
    p = (async () => {
      try {
        const token = getToken();
        const r = await fetch(apiUrl('/api/me/accessibility/speech'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ text, lang }),
        });
        if (!r.ok) throw new Error(String(r.status));
        return URL.createObjectURL(await r.blob());
      } catch {
        audioCache.delete(key);
        enaraDownUntil = Date.now() + ENARA_DOWN_MS;
        return null;
      }
    })();
    audioCache.set(key, p);
    if (audioCache.size > 200) audioCache.delete(audioCache.keys().next().value as string);
  }
  return p;
}

function stopSound() {
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio = null;
  }
  clearTimeout(deviceTimer);
  try { window.speechSynthesis?.cancel(); } catch { /* no device voice */ }
}

function speakWithDevice(text: string, mine: number, done: () => void) {
  set({ source: 'device' });
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  // No device voice (or it never starts): move on after about the time the sentence takes to say.
  const guess = setTimeout(() => { if (mine === run) done(); }, 1500 + text.length * 70);
  deviceTimer = guess;
  if (!synth) return;
  try {
    const u = new SpeechSynthesisUtterance(text);
    const arabic = langOf(text) === 'ar';
    u.lang = arabic ? 'ar-SA' : 'en-GB';
    const voice = synth.getVoices?.().find((x) => x.lang?.toLowerCase().startsWith(arabic ? 'ar' : 'en'));
    if (voice) u.voice = voice;
    u.rate = 0.95;
    u.onend = () => { clearTimeout(guess); if (mine === run) done(); };
    synth.speak(u);
  } catch { /* the guess timer moves on */ }
}

async function playIndex(i: number) {
  const mine = ++run;
  stopSound();
  if (i < 0 || i >= state.sentences.length) {
    set({ playing: false, index: Math.max(0, Math.min(i, state.sentences.length - 1)) });
    return;
  }
  set({ index: i, playing: true });
  const text = state.sentences[i];
  const after = () => { if (mine === run) void playIndex(i + 1); };
  if (useEnaraVoice && Date.now() >= enaraDownUntil) {
    // The next sentence is asked for while this one plays.
    const url = await fetchSentence(text);
    if (state.sentences[i + 1] && Date.now() >= enaraDownUntil) void fetchSentence(state.sentences[i + 1]);
    if (mine !== run) return;
    if (url) {
      set({ source: 'enara' });
      const a = new Audio(url);
      audio = a;
      a.onended = after;
      a.onerror = () => { if (mine === run) speakWithDevice(text, mine, after); };
      try {
        await a.play();
        return;
      } catch {
        if (mine !== run) return;
      }
    }
  }
  speakWithDevice(text, mine, after);
}

/** Opens the reader on a text and starts reading from its first sentence. False when there is nothing to read. */
export function startReading(text: string): boolean {
  const sentences = splitSentences(text);
  if (!sentences.length) return false;
  set({ open: true, sentences, index: 0, playing: false, source: null });
  void playIndex(0);
  return true;
}
export function pauseReading(): void {
  run++;
  stopSound();
  set({ playing: false });
}
export function toggleReading(): void {
  if (!state.open) return;
  if (state.playing) pauseReading();
  else void playIndex(state.index);
}
export const nextSentence = (): void => { if (state.open) void playIndex(Math.min(state.index + 1, state.sentences.length - 1)); };
export const previousSentence = (): void => { if (state.open) void playIndex(Math.max(0, state.index - 1)); };
export const repeatSentence = (): void => { if (state.open) void playIndex(state.index); };
export function closeReader(): void {
  run++;
  stopSound();
  set(CLOSED);
}

export function useReader(): ReaderState {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    setS(state);
    return () => { listeners.delete(setS); };
  }, []);
  return s;
}

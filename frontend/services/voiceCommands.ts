// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md): voice commands. A student with voiceCommands on presses "Start
// listening" once; the browser's speech recognition (the same one the course tutor's microphone button uses) then listens until
// they press Stop. Short phrases in Arabic or English are commands (next / التالي, back / رجوع, read / اقرأ, repeat / كرر,
// pause / توقف, answer / جاوب, submit / إرسال, cancel / إلغاء, choose 2 / اختر ٢, help / مساعدة); after "answer" what they say
// is written into the answer box until "submit" (it is sent) or "cancel". The page in front of the student says what each command
// does there (registerVoiceHandlers); the reader bar answers read / repeat / pause / next / back while it is reading.
import { useEffect, useState } from 'react';

export type CommandKind = 'next' | 'back' | 'read' | 'repeat' | 'pause' | 'answer' | 'submit' | 'cancel' | 'help' | 'choose';
export interface VoiceCommand { kind: CommandKind; n?: number }

/** Lower case; no Arabic marks or tatweel; alef, teh marbuta and yeh forms made one; punctuation gone. */
export function normalizeSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const FILLER = new Set(['please', 'now', 'ok', 'okay', 'the', 'من', 'فضلك', 'لو', 'سمحت', 'يا', 'enara', 'انارة', 'انارا']);
const PHRASES: [CommandKind, string[]][] = [
  ['next', ['next', 'next one', 'go next', 'forward', 'التالي', 'التاليه', 'اللي بعده', 'بعده', 'بعد كده', 'الي بعده']],
  ['back', ['back', 'go back', 'previous', 'رجوع', 'ارجع', 'السابق', 'السابقه', 'اللي قبله', 'قبله']],
  ['read', ['read', 'read aloud', 'read it', 'read this', 'اقرا', 'اقراها', 'اقراه', 'اقرا بصوت عالي']],
  ['repeat', ['repeat', 'again', 'say again', 'say it again', 'كرر', 'كررها', 'اعد', 'اعيد', 'عيد', 'تاني', 'مره تانيه', 'مره اخري']],
  ['pause', ['pause', 'stop', 'stop reading', 'wait', 'توقف', 'قف', 'وقف', 'استني', 'انتظر']],
  ['answer', ['answer', 'my answer', 'reply', 'جاوب', 'اجاوب', 'اجب', 'اجابه', 'اجابتي', 'رد']],
  ['submit', ['submit', 'send', 'send it', 'done', 'ارسال', 'ارسل', 'ابعت', 'تم', 'خلصت']],
  ['cancel', ['cancel', 'never mind', 'الغاء', 'الغي', 'بلاش']],
  ['help', ['help', 'commands', 'what can i say', 'مساعده', 'الاوامر', 'ساعدني']],
];
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, a: 1, b: 2, c: 3, d: 4,
  واحد: 1, اثنين: 2, اتنين: 2, اثنان: 2, ثلاثه: 3, تلاته: 3, اربعه: 4, خمسه: 5, الاول: 1, الثاني: 2, التاني: 2, الثالث: 3, التالت: 3, الرابع: 4, الخامس: 5,
  ا: 1, ب: 2, ج: 3, د: 4,
};
const CHOOSE = ['choose', 'option', 'pick', 'answer', 'اختر', 'اختار', 'الخيار', 'خيار', 'رقم', 'الاجابه'];

/** A short phrase heard as a command, or null (ordinary speech is never a command: at most four words after fillers). */
export function parseCommand(transcript: string): VoiceCommand | null {
  const words = normalizeSpeech(transcript).split(' ').filter((w) => w && !FILLER.has(w));
  if (!words.length || words.length > 4) return null;
  const said = words.join(' ');
  // "choose 2", "option two", "اختر ٢", "الخيار الثاني"
  if (words.length === 2 && CHOOSE.includes(words[0])) {
    const n = /^\d$/.test(words[1]) ? Number(words[1]) : NUMBER_WORDS[words[1]];
    if (n && n >= 1 && n <= 9) return { kind: 'choose', n };
  }
  for (const [kind, phrases] of PHRASES) if (phrases.includes(said)) return { kind };
  return null;
}

/** In dictation: what was said, and whether it ends with submit (send it) or is only cancel. */
export function parseDictation(transcript: string): { text: string; submit: boolean; cancel: boolean } {
  const raw = transcript.replace(/\s+/g, ' ').trim();
  const whole = parseCommand(raw);
  if (whole?.kind === 'cancel') return { text: '', submit: false, cancel: true };
  if (whole?.kind === 'submit') return { text: '', submit: true, cancel: false };
  const words = raw.split(' ');
  const last = words.length > 1 ? parseCommand(words[words.length - 1]) : null;
  if (last?.kind === 'submit') return { text: words.slice(0, -1).join(' '), submit: true, cancel: false };
  return { text: raw, submit: false, cancel: false };
}

/** Where dictated words go after "answer". */
export interface DictationTarget { append(text: string): void; submit(): void }
export interface VoiceHandlers {
  next?: () => boolean | void;
  back?: () => boolean | void;
  read?: () => boolean | void;
  answer?: () => DictationTarget | null;
  choose?: (n: number) => boolean | void;
}

const stack: VoiceHandlers[] = [];
/** The page in front of the student says what the commands do there (the newest registration first). Returns the unregister. */
export function registerVoiceHandlers(h: VoiceHandlers): () => void {
  stack.unshift(h);
  return () => {
    const i = stack.indexOf(h);
    if (i >= 0) stack.splice(i, 1);
  };
}
export function useVoiceHandlers(h: VoiceHandlers, deps: unknown[]): void {
  useEffect(() => registerVoiceHandlers(h), deps); // eslint-disable-line react-hooks/exhaustive-deps
}
export function handlerFor<K extends keyof VoiceHandlers>(k: K): VoiceHandlers[K] | undefined {
  return stack.find((h) => h[k])?.[k];
}

export interface VoiceState {
  supported: boolean;
  listening: boolean;
  mode: 'command' | 'dictation';
  lang: 'ar' | 'en';
  /** The last thing heard, and what was done with it (shown on the bar). */
  heard: string;
  done: string;
  helpOpen: boolean;
  error: string;
}

type Rec = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives?: number;
  start(): void; stop(): void; abort?(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
};
const recognitionClass = (): (new () => Rec) | undefined => {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

let vstate: VoiceState = { supported: false, listening: false, mode: 'command', lang: 'en', heard: '', done: '', helpOpen: false, error: '' };
const vlisteners = new Set<(s: VoiceState) => void>();
function vset(next: Partial<VoiceState>) {
  vstate = { ...vstate, ...next };
  vlisteners.forEach((l) => l(vstate));
}
export const voiceState = (): VoiceState => vstate;

/** The reader bar's own answers, set by the reader component (it knows whether it is reading). */
export interface ReaderControl { reading(): boolean; read?(): boolean; repeat(): void; pause(): void; next(): void; back(): void }
let reader: ReaderControl | null = null;
export const setReaderControl = (r: ReaderControl | null): void => { reader = r; };

let rec: Rec | null = null;
let wanted = false;
let dictation: DictationTarget | null = null;

/** Acts on one heard phrase (also used by the tests and the E2E stand-in for the browser's recognition). */
export function handleHeard(transcript: string): void {
  const heard = transcript.trim();
  if (!heard) return;
  if (vstate.mode === 'dictation' && dictation) {
    const d = parseDictation(heard);
    if (d.cancel) { dictation = null; return vset({ mode: 'command', heard, done: 'Answer cancelled · أُلغيت الإجابة' }); }
    if (d.text) dictation.append(d.text);
    if (d.submit) {
      const target = dictation;
      dictation = null;
      vset({ mode: 'command', heard, done: 'Answer sent · أُرسلت الإجابة' });
      target.submit();
      return;
    }
    return vset({ heard, done: 'Written in your answer · كُتب في إجابتك' });
  }
  const cmd = parseCommand(heard);
  if (!cmd) return vset({ heard, done: 'Not a command · ليس أمرًا' });
  const reading = reader?.reading() ?? false;
  const ok = (label: string) => vset({ heard, done: label });
  switch (cmd.kind) {
    case 'help': return vset({ heard, done: 'Commands · الأوامر', helpOpen: !vstate.helpOpen });
    case 'pause': reader?.pause(); return ok('Paused · توقّف');
    case 'repeat': reader?.repeat(); return ok('Repeating · إعادة');
    case 'read': {
      const h = handlerFor('read');
      if ((h && h() !== false) || reader?.read?.()) return ok('Reading · قراءة');
      return ok('Nothing to read here · لا شيء للقراءة هنا');
    }
    case 'next': {
      if (reading) { reader!.next(); return ok('Next sentence · الجملة التالية'); }
      const h = handlerFor('next');
      return ok(h && h() !== false ? 'Next · التالي' : 'No next here · لا يوجد تالٍ هنا');
    }
    case 'back': {
      if (reading) { reader!.back(); return ok('Previous sentence · الجملة السابقة'); }
      const h = handlerFor('back');
      return ok(h && h() !== false ? 'Back · رجوع' : 'No previous here · لا يوجد سابق هنا');
    }
    case 'choose': {
      const h = handlerFor('choose');
      return ok(h && h(cmd.n!) !== false ? `Chose ${cmd.n} · اخترت ${cmd.n}` : 'No choices here · لا توجد خيارات هنا');
    }
    case 'answer': {
      const target = handlerFor('answer')?.() ?? null;
      if (!target) return ok('No answer box here · لا يوجد مربع إجابة هنا');
      dictation = target;
      return vset({ heard, mode: 'dictation', done: 'Say your answer, then "submit" · قل إجابتك ثم "إرسال"' });
    }
    case 'submit': case 'cancel': return ok('Say "answer" first · قل "جاوب" أولًا');
  }
}

function startRecognizer() {
  const Cls = recognitionClass();
  if (!Cls) return vset({ supported: false, listening: false, error: 'This browser has no speech recognition · هذا المتصفح لا يدعم التعرّف على الكلام' });
  try {
    rec?.abort?.();
    const r = new Cls();
    r.lang = vstate.lang === 'ar' ? 'ar-EG' : 'en-US';
    r.continuous = true;
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) handleHeard(e.results[i][0]?.transcript ?? '');
    };
    r.onerror = (e) => {
      if (e?.error === 'not-allowed' || e?.error === 'service-not-allowed') {
        wanted = false;
        vset({ listening: false, error: 'The microphone is blocked · الميكروفون محجوب' });
      }
    };
    // The browser stops after a silence: start again while the student wants it on.
    r.onend = () => { if (wanted && rec === r) setTimeout(() => { if (wanted && rec === r) { try { r.start(); } catch { /* already started */ } } }, 250); };
    rec = r;
    r.start();
    vset({ listening: true, error: '' });
  } catch {
    vset({ listening: false, error: 'Listening could not start · تعذّر بدء الاستماع' });
  }
}

export function startListening(): void {
  wanted = true;
  startRecognizer();
}
export function stopListening(): void {
  wanted = false;
  dictation = null;
  const r = rec;
  rec = null;
  try { r?.stop(); } catch { /* not started */ }
  vset({ listening: false, mode: 'command' });
}
export function setListenLanguage(lang: 'ar' | 'en'): void {
  vset({ lang });
  if (wanted) startRecognizer();
}
export const setHelpOpen = (open: boolean): void => vset({ helpOpen: open });

export function initVoiceCommands(lang: 'ar' | 'en'): void {
  vset({ supported: Boolean(recognitionClass()), lang: vstate.listening ? vstate.lang : lang });
}

export function useVoiceCommands(): VoiceState {
  const [s, setS] = useState(vstate);
  useEffect(() => {
    vlisteners.add(setS);
    setS(vstate);
    return () => { vlisteners.delete(setS); };
  }, []);
  return s;
}

/** The help list, both languages. */
export const COMMAND_HELP: { en: string; ar: string; what: { en: string; ar: string } }[] = [
  { en: 'next', ar: 'التالي', what: { en: 'next lesson, or next sentence while reading', ar: 'الدرس التالي، أو الجملة التالية أثناء القراءة' } },
  { en: 'back', ar: 'رجوع', what: { en: 'previous lesson or sentence', ar: 'الدرس أو الجملة السابقة' } },
  { en: 'read', ar: 'اقرأ', what: { en: 'read this page aloud', ar: 'اقرأ هذه الصفحة بصوت عالٍ' } },
  { en: 'repeat', ar: 'كرر', what: { en: 'read the sentence again', ar: 'أعد قراءة الجملة' } },
  { en: 'pause', ar: 'توقف', what: { en: 'stop reading', ar: 'أوقف القراءة' } },
  { en: 'choose 2', ar: 'اختر ٢', what: { en: 'pick choice 2 of the question', ar: 'اختر الخيار ٢ في السؤال' } },
  { en: 'answer', ar: 'جاوب', what: { en: 'then say your answer', ar: 'ثم قل إجابتك' } },
  { en: 'submit', ar: 'إرسال', what: { en: 'send your answer', ar: 'أرسل إجابتك' } },
  { en: 'cancel', ar: 'إلغاء', what: { en: 'stop the answer', ar: 'ألغِ الإجابة' } },
  { en: 'help', ar: 'مساعدة', what: { en: 'show or hide this list', ar: 'أظهر أو أخفِ هذه القائمة' } },
];

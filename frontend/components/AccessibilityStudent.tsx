import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Delete, HelpCircle, Lock, Mic, MicOff, Pause, Play, RotateCcw, Send, Volume2, X } from 'lucide-react';
import { readAloud, settingsSummary, useA11y, useMyAccessibility } from '../services/accessibility';
import { apiRequest } from '../services/apiService';
import {
  closeReader, nextSentence, pauseReading, previousSentence, readerState, repeatSentence, setReaderVoice, startReading, toggleReading, useReader,
} from '../services/enaraReader';
import {
  COMMAND_HELP, initVoiceCommands, setHelpOpen, setListenLanguage, setReaderControl, startListening, stopListening, useVoiceCommands,
} from '../services/voiceCommands';
import { GROUPS, SYMBOLS, buildSentence, symbolById } from '../services/symbols';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; LMS_ACCESSIBILITY_ENABLED). The student's side: what their teacher set,
// locked (never a control to change it), and the device-voice "Read aloud" button. Nothing renders while the switch is off or
// nothing is set for this student.
// Week 2 (docs/accessibility/WEEK2_NOTES.md): read aloud in ENARA's voice (the reader bar), lesson pictures with descriptions,
// voice commands (the listening bar) and the symbol board. Each only for a student whose teacher switched it on.

/** "Accessibility: set by your teacher", in both languages, with what is switched on. A thin bar above the student's pages, in
 * both designs; the list of what is on opens under it. Locked: no control here changes anything. Week 2's reader and listening
 * bars come with it (they float over the page). */
export const MyAccessibilityNote: React.FC = () => {
  const mine = useMyAccessibility();
  if (!mine.enabled || !mine.settings) return null;
  const what = settingsSummary(mine.settings);
  return (
    <>
      <details className="shrink-0 bg-sky-50 border-b border-sky-200 px-4 sm:px-8 py-1.5 text-xs text-slate-700" role="note" data-testid="a11y-student-note">
        <summary className="cursor-pointer font-semibold text-slate-800 flex items-center gap-1.5 flex-wrap">
          <Lock size={12} aria-hidden="true" />
          <span lang="en">Accessibility: set by your teacher</span>
          <span aria-hidden="true">·</span>
          <span lang="ar" dir="rtl">إمكانية الوصول: يضبطها معلّمك</span>
        </summary>
        <div className="mt-1 space-y-0.5">
          <p lang="en">{what.en}</p>
          <p lang="ar" dir="rtl">{what.ar}</p>
          <p lang="en" className="text-slate-500">These are switched on and locked. Ask your teacher for a change.</p>
          <p lang="ar" dir="rtl" className="text-slate-500">هذه الإعدادات مفعّلة ومقفلة. اطلب من معلّمك إذا أردت تغييرها.</p>
        </div>
      </details>
      <ReaderBar />
      <VoiceCommandBar />
    </>
  );
};

/** The main text of the page in front of the student (marked data-a11y-read-main), for the "read" voice command. */
function mainText(): string {
  const el = typeof document !== 'undefined' ? document.querySelector<HTMLElement>('[data-a11y-read-main]') : null;
  return el?.innerText?.trim() ?? '';
}

/** Read aloud: ENARA's voice (the reader bar) when enaraVoice is on, else the device's voice as in week 1. Shown only when the
 * student's settings have one of them on. */
export const ReadAloudButton: React.FC<{ text: string | (() => string); lang?: 'ar' | 'en'; className?: string }> = ({ text, lang, className }) => {
  const a11y = useA11y();
  if (!a11y?.readAloud && !a11y?.enaraVoice) return null;
  const enara = a11y.enaraVoice;
  return (
    <button type="button" data-testid={enara ? 'a11y-read-aloud-enara' : 'a11y-read-aloud'}
      onClick={() => { const t = typeof text === 'function' ? text() : text; if (enara) startReading(t); else readAloud(t, lang); }}
      className={className ?? 'inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50'}
      aria-label={enara ? "Read aloud in ENARA's voice · اقرأ بصوت إنارة" : 'Read aloud · اقرأ بصوت عالٍ'}>
      <Volume2 size={14} aria-hidden="true" /> <span lang="en">Read aloud</span> <span aria-hidden="true">·</span> <span lang="ar">اقرأ</span>
    </button>
  );
};

const barBtn = 'inline-flex items-center justify-center gap-1 h-9 min-w-9 px-2 rounded-lg border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50';

/** The reader: the sentences of what is being read, the current one highlighted, with back / play-pause / next / repeat / close. */
const ReaderBar: React.FC = () => {
  const a11y = useA11y();
  const r = useReader();
  const listRef = useRef<HTMLOListElement>(null);
  const warmed = useRef(false);
  const enara = Boolean(a11y?.enaraVoice);
  useEffect(() => {
    setReaderVoice(enara);
    // ENARA's voice sleeps when unused: wake it when the student's pages open, so the first sentence is not long in coming.
    if (enara && !warmed.current) {
      warmed.current = true;
      void apiRequest('POST', '/api/me/accessibility/speech/warm').catch(() => undefined);
    }
  }, [enara]);
  useEffect(() => {
    if (!a11y?.readAloud && !enara && !a11y?.voiceCommands) return;
    setReaderControl({
      reading: () => readerState().open && readerState().playing,
      read: () => { const t = mainText(); return t ? startReading(t) : false; },
      repeat: repeatSentence, pause: pauseReading, next: nextSentence, back: previousSentence,
    });
    return () => setReaderControl(null);
  }, [a11y?.readAloud, enara, a11y?.voiceCommands]);
  useEffect(() => () => closeReader(), []);
  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [r.index]);
  if (!r.open) return null;
  return (
    <section data-testid="a11y-reader" data-a11y-float data-index={r.index} aria-label="Read aloud · القراءة بصوت عالٍ"
      className="fixed bottom-4 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-[28rem] z-[70] rounded-xl border-2 border-teal-700 bg-white shadow-xl p-3 space-y-2">
      <div className="flex items-center gap-1.5 flex-wrap">
        <button type="button" className={barBtn} data-testid="a11y-reader-back" onClick={previousSentence} aria-label="Previous sentence · الجملة السابقة"><ChevronLeft size={16} aria-hidden="true" /></button>
        <button type="button" className={`${barBtn} bg-teal-700 text-white border-teal-700 hover:bg-teal-800`} data-testid="a11y-reader-toggle" data-state={r.playing ? 'playing' : 'paused'}
          onClick={toggleReading} aria-label={r.playing ? 'Pause · إيقاف مؤقت' : 'Play · تشغيل'}>
          {r.playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          <span lang="en">{r.playing ? 'Pause' : 'Play'}</span>
        </button>
        <button type="button" className={barBtn} data-testid="a11y-reader-next" onClick={nextSentence} aria-label="Next sentence · الجملة التالية"><ChevronRight size={16} aria-hidden="true" /></button>
        <button type="button" className={barBtn} data-testid="a11y-reader-repeat" onClick={repeatSentence} aria-label="Repeat · كرر"><RotateCcw size={14} aria-hidden="true" /></button>
        <span className="text-xs text-slate-600 ms-1" data-testid="a11y-reader-source" data-source={r.source ?? ''}>
          {r.source === 'enara' ? "ENARA's voice · صوت إنارة" : r.source === 'device' ? 'Device voice · صوت الجهاز' : ''}
          {' '}<span aria-hidden="true">·</span> {r.index + 1}/{r.sentences.length}
        </span>
        <button type="button" className={`${barBtn} ms-auto`} data-testid="a11y-reader-close" onClick={closeReader} aria-label="Close the reader · أغلق القارئ"><X size={16} aria-hidden="true" /></button>
      </div>
      <ol ref={listRef} className="max-h-40 overflow-y-auto text-sm leading-relaxed space-y-1" dir="auto">
        {r.sentences.map((s, i) => (
          <li key={i} data-testid="a11y-reader-sentence" aria-current={i === r.index ? 'true' : undefined} dir="auto"
            className={i === r.index ? 'rounded px-1.5 bg-yellow-200 text-slate-900 font-semibold' : 'px-1.5 text-slate-600'}>
            {s}
          </li>
        ))}
      </ol>
      <p className="sr-only" aria-live="polite">{r.sentences[r.index]}</p>
    </section>
  );
};

/** Voice commands: one button starts and stops listening; a clear "Listening" light while it listens; the last thing heard and
 * what was done with it; the list of commands. */
const VoiceCommandBar: React.FC = () => {
  const a11y = useA11y();
  const mine = useMyAccessibility();
  const v = useVoiceCommands();
  const on = Boolean(a11y?.voiceCommands);
  useEffect(() => {
    if (on) initVoiceCommands(mine.uiLanguage);
    else stopListening();
  }, [on, mine.uiLanguage]);
  useEffect(() => () => stopListening(), []);
  if (!on) return null;
  return (
    <section data-testid="a11y-voice" data-a11y-float aria-label="Voice commands · الأوامر الصوتية" data-listening={v.listening ? 'yes' : 'no'} data-mode={v.mode}
      className="fixed bottom-4 left-4 z-[70] w-72 max-w-[calc(100vw-2rem)] rounded-xl border-2 border-slate-800 bg-white shadow-xl p-2.5 space-y-2 text-sm">
      <div className="flex items-center gap-2">
        <button type="button" data-testid="a11y-voice-toggle" aria-pressed={v.listening} disabled={!v.supported && !v.listening}
          onClick={() => (v.listening ? stopListening() : startListening())}
          className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-bold ${v.listening ? 'bg-rose-600 text-white' : 'bg-slate-800 text-white'} disabled:opacity-50`}>
          {v.listening ? <MicOff size={14} aria-hidden="true" /> : <Mic size={14} aria-hidden="true" />}
          {v.listening ? 'Stop · إيقاف' : 'Start listening · ابدأ الاستماع'}
        </button>
        <div className="inline-flex rounded-lg border border-slate-300 overflow-hidden text-xs" role="group" aria-label="Listening language · لغة الاستماع">
          {(['en', 'ar'] as const).map((l) => (
            <button key={l} type="button" aria-pressed={v.lang === l} onClick={() => setListenLanguage(l)} data-testid={`a11y-voice-lang-${l}`}
              className={`px-2 h-9 ${v.lang === l ? 'bg-slate-800 text-white' : 'bg-white text-slate-700'}`}>{l === 'en' ? 'EN' : 'ع'}</button>
          ))}
        </div>
        <button type="button" className="ms-auto p-1.5 rounded-md hover:bg-slate-100" data-testid="a11y-voice-help-toggle" aria-expanded={v.helpOpen}
          onClick={() => setHelpOpen(!v.helpOpen)} aria-label="Voice commands list · قائمة الأوامر"><HelpCircle size={18} aria-hidden="true" /></button>
      </div>
      <p className="flex items-center gap-2 text-xs font-semibold" role="status" aria-live="polite" data-testid="a11y-voice-status">
        <span className={`inline-block h-3 w-3 rounded-full ${v.listening ? (v.mode === 'dictation' ? 'bg-amber-500 animate-pulse' : 'bg-rose-600 animate-pulse') : 'bg-slate-300'}`} aria-hidden="true" />
        {v.listening ? (v.mode === 'dictation' ? 'Listening to your answer… · أستمع لإجابتك…' : 'Listening for commands… · أستمع للأوامر…') : 'Not listening · لا أستمع'}
      </p>
      {!v.supported && !v.error && <p className="text-xs text-rose-800" role="note">This browser has no speech recognition (use Chrome, Edge or Safari) · هذا المتصفح لا يدعم التعرّف على الكلام (استخدم Chrome أو Edge أو Safari)</p>}
      {v.error && <p className="text-xs text-rose-800" role="alert">{v.error}</p>}
      {(v.heard || v.done) && (
        <p className="text-xs text-slate-700" data-testid="a11y-voice-heard" dir="auto">
          <span className="text-slate-500">Heard · سمعت:</span> “{v.heard}” → <span data-testid="a11y-voice-done">{v.done}</span>
        </p>
      )}
      {v.helpOpen && (
        <ul className="text-xs space-y-0.5 border-t border-slate-200 pt-1.5" data-testid="a11y-voice-help">
          {COMMAND_HELP.map((c) => (
            <li key={c.en}><b>“{c.en}”</b> · <b lang="ar">«{c.ar}»</b>: <span lang="en">{c.what.en}</span> · <span lang="ar" dir="rtl">{c.what.ar}</span></li>
          ))}
        </ul>
      )}
    </section>
  );
};

/** A lesson's pictures: every picture has its description as alt text (screen readers read it); with pictureDescriptions on, the
 * description is shown under the picture too. A picture the teacher has not described yet says so. */
export const LessonPictures: React.FC<{ pictures?: { id: string; url: string; description: string }[] }> = ({ pictures }) => {
  const a11y = useA11y();
  if (!pictures?.length) return null;
  const show = Boolean(a11y?.pictureDescriptions);
  return (
    <section className="mb-8 space-y-4" aria-label="Lesson pictures · صور الدرس" data-testid="a11y-lesson-pictures">
      {pictures.map((p) => (
        <figure key={p.id} className="border border-[#e5e7eb] rounded-lg p-3 bg-white" data-testid="a11y-lesson-picture">
          <img src={p.url} alt={p.description || 'A lesson picture with no description yet · صورة درس بلا وصف بعد'} loading="lazy" className="max-h-96 w-auto mx-auto rounded" />
          {show && (
            <figcaption className="mt-2 text-sm text-slate-800" dir="auto" data-testid="a11y-picture-description">
              <span className="font-semibold">Picture · صورة: </span>{p.description || 'No description yet; your teacher can see this. · لا وصف بعد؛ يرى معلّمك ذلك.'}
            </figcaption>
          )}
        </figure>
      ))}
    </section>
  );
};

/** The lesson pictures' descriptions, for reading aloud with the lesson (only when pictureDescriptions is on). */
export function picturesForReading(pictures: { description: string }[] | undefined, on: boolean): string[] {
  if (!on || !pictures?.length) return [];
  return pictures.filter((p) => p.description).map((p) => `${/[\u0600-\u06FF]/.test(p.description) ? 'صورة' : 'Picture'}: ${p.description.trim().replace(/([^.!?؟])$/, '$1.')}`);
}

/** The symbol board: tap symbols to build a sentence, hear it, and send it as the answer or message. Both languages. */
export const SymbolBoard: React.FC<{ onSend: (text: string) => void; sendLabel?: { en: string; ar: string }; testId?: string; dark?: boolean; maxHeight?: string; wrapClass?: string }> = ({ onSend, sendLabel, testId = 'a11y-symbol-board', dark, maxHeight = 'max-h-80', wrapClass }) => {
  const a11y = useA11y();
  const mine = useMyAccessibility();
  const [ids, setIds] = useState<string[]>([]);
  const [lang, setLang] = useState<'ar' | 'en'>(mine.uiLanguage);
  if (!a11y?.symbolBoard) return null;
  const sentence = buildSentence(ids, lang);
  const speak = () => { if (!sentence) return; if (a11y.enaraVoice) startReading(sentence); else readAloud(sentence, lang); };
  const send = () => { if (!sentence) return; onSend(sentence); setIds([]); };
  const label = sendLabel ?? { en: 'Send', ar: 'إرسال' };
  const small = 'inline-flex items-center gap-1 h-9 px-2.5 rounded-lg border text-xs font-semibold disabled:opacity-40';
  const board = (
    <details open className={`rounded-xl border-2 ${dark ? 'border-slate-500 bg-slate-900 text-white' : 'border-teal-700 bg-white text-slate-900'} p-2 text-sm`} data-testid={testId}>
      <summary className="cursor-pointer font-bold text-xs">Symbol board · لوحة الرموز</summary>
      <div className={`mt-2 space-y-2 overflow-y-auto ${maxHeight}`}>
        <div className="flex items-center gap-2 flex-wrap">
          <output className={`flex-1 min-h-10 rounded-lg border px-2 py-1.5 ${dark ? 'border-slate-500 bg-slate-800' : 'border-slate-300 bg-slate-50'} flex flex-wrap items-center gap-1`}
            aria-live="polite" aria-label="Your sentence · جملتك" dir={lang === 'ar' ? 'rtl' : 'ltr'} data-testid="a11y-symbol-sentence">
            {ids.map((id, i) => <span key={i} aria-hidden="true" className="text-lg">{symbolById(id)?.emoji}</span>)}
            <span className="font-semibold" data-testid="a11y-symbol-text">{sentence || (lang === 'ar' ? 'اختر رموزًا…' : 'Tap symbols…')}</span>
          </output>
          <div className="inline-flex rounded-lg border border-slate-300 overflow-hidden text-xs" role="group" aria-label="Board language · لغة اللوحة">
            {(['en', 'ar'] as const).map((l) => (
              <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)} data-testid={`a11y-symbol-lang-${l}`}
                className={`px-2 h-9 ${lang === l ? 'bg-teal-700 text-white' : dark ? 'bg-slate-800 text-white' : 'bg-white text-slate-700'}`}>{l === 'en' ? 'EN' : 'عربي'}</button>
            ))}
          </div>
        </div>
        <div className="flex gap-1.5 flex-wrap">
          <button type="button" className={`${small} border-slate-300`} disabled={!sentence} onClick={speak} data-testid="a11y-symbol-speak" aria-label="Hear the sentence · اسمع الجملة"><Volume2 size={14} aria-hidden="true" /> Hear · اسمع</button>
          <button type="button" className={`${small} border-slate-300`} disabled={!ids.length} onClick={() => setIds((x) => x.slice(0, -1))} data-testid="a11y-symbol-undo" aria-label="Remove the last symbol · احذف آخر رمز"><Delete size={14} aria-hidden="true" /> Undo · تراجع</button>
          <button type="button" className={`${small} border-slate-300`} disabled={!ids.length} onClick={() => setIds([])} data-testid="a11y-symbol-clear">Clear · مسح</button>
          <button type="button" className={`${small} ms-auto bg-teal-700 border-teal-700 text-white`} disabled={!sentence} onClick={send} data-testid="a11y-symbol-send">
            <Send size={14} aria-hidden="true" /> {label.en} · {label.ar}
          </button>
        </div>
        {GROUPS.map((g) => (
          <div key={g.id}>
            <p className="text-[11px] font-semibold opacity-70 mb-1">{g.en} · {g.ar}</p>
            <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
              {SYMBOLS.filter((s) => s.group === g.id).map((s) => (
                <button key={s.id} type="button" data-testid={`a11y-symbol-${s.id}`} onClick={() => setIds((x) => [...x, s.id].slice(-30))}
                  aria-label={`${s.en} · ${s.ar}`}
                  className={`flex flex-col items-center justify-center min-h-16 rounded-lg border p-1 ${dark ? 'border-slate-600 bg-slate-800 hover:bg-slate-700' : 'border-slate-200 bg-white hover:bg-teal-50'}`}>
                  <span className="text-2xl leading-none font-bold" aria-hidden="true">{s.emoji}</span>
                  <span className="text-[11px] leading-tight mt-1 text-center" lang="en">{s.en}</span>
                  <span className="text-[11px] leading-tight text-center" lang="ar" dir="rtl">{s.ar}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
  return wrapClass ? <div className={wrapClass}>{board}</div> : board;
};

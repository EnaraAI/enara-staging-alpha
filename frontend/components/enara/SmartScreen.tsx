import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EnaraLogo } from '../brand/EnaraLogo';

// smartScreen: the live tutor's board, next to the tutor (in place of the Visual Aid panel), for every subject. The server draws it
// with the tutor's own model (backend services/smartBoard.ts) as a page whose parts are marked data-step 1..n; the page runs in a
// sandboxed frame whose only script shows the parts up to the step posted here. Each sentence that starts with a board tag reveals
// the next part as it starts (`revealed` counts them); the learner can step back and forward, zoom, and write an answer, which
// reaches the tutor like something said.

export type BoardLang = 'ar' | 'en';

/** Everything the board shows: the page, and how far the tutor has built it up. */
export interface BoardState {
  html: string | null;
  drawing: boolean;
  revealed: number;
}
export const EMPTY_BOARD: BoardState = { html: null, drawing: false, revealed: 0 };
/** Reveal everything (the turn ended with parts never mentioned). */
export const ALL_PARTS = 99;
/** The board never jumps (7 Dec 2026): when several parts are due at once (a board that arrives late, the end of a reply), they
 *  appear one after another, this far apart; a single new part appears at once. */
export const STEP_MS = 700;

/** A board page's id and version (the server streams one drawing as several versions of the same id). */
export function boardMeta(html: string | null): { id: string | null; rev: number } {
  if (!html) return { id: null, rev: 0 };
  const id = /<meta name="enara-board-id" content="([^"]*)"/.exec(html)?.[1] ?? null;
  const rev = Number(/<meta name="enara-board-rev" content="(\d+)"/.exec(html)?.[1] ?? 0);
  return { id, rev };
}
/** Whether `next` should replace `prev` on the board: not an older version of the same drawing (a poll that lags the stream). */
export function newerBoard(prev: string | null, next: string): boolean {
  if (!prev || prev === next) return prev !== next;
  const a = boardMeta(prev); const b = boardMeta(next);
  return !(a.id && a.id === b.id && b.rev < a.rev);
}

const TEXT = {
  ar: {
    title: 'السبورة الذكية',
    step: (at: number, of: number) => `الخطوة ${num(at, 'ar')} من ${num(of, 'ar')}`,
    prev: 'السابقة',
    next: 'التالية',
    zoomIn: 'تكبير +',
    zoomOut: 'تصغير −',
    now: 'العودة إلى الآن',
    write: '✎ اكتب إجابتك هنا…',
    send: 'إرسال',
    turn: '🎤 دورك، المعلّم يستمع إليك',
    empty: 'سيرسم المعلّم هنا وهو يشرح.',
    drawing: 'يرسم المعلّم على السبورة…',
    label: 'إجابتك',
  },
  en: {
    title: 'Smart Board',
    step: (at: number, of: number) => `Step ${at} of ${of}`,
    prev: 'Previous',
    next: 'Next',
    zoomIn: 'Zoom +',
    zoomOut: 'Zoom −',
    now: 'Back to now',
    write: '✎ Type your answer here…',
    send: 'Send',
    turn: '🎤 Your turn: your tutor is listening',
    empty: 'Your tutor draws here while explaining.',
    drawing: 'Your tutor is drawing on the board…',
    label: 'Your answer',
  },
} as const;

function num(n: number, lang: BoardLang): string {
  return lang === 'ar' ? n.toLocaleString('ar-EG') : String(n);
}

/** The board page's language: Arabic when its root is right-to-left. */
export const boardLang = (html: string | null, fallback: BoardLang): BoardLang => (html ? (/<html[^>]*\sdir="rtl"/.test(html) ? 'ar' : 'en') : fallback);

export const SmartScreen: React.FC<{
  board: BoardState;
  // The call's language, until a board says otherwise.
  lang: BoardLang;
  // The tutor has finished and is listening: the learner's turn.
  listening: boolean;
  onAnswer: (text: string) => void;
  className?: string;
}> = ({ board, lang: callLang, listening, onAnswer, className = '' }) => {
  const { html, drawing, revealed } = board;
  const frameRef = useRef<HTMLIFrameElement>(null);
  // The frame's page: replaced only by a NEW drawing; a newer version of the same drawing goes into the frame as a message.
  const [frameHtml, setFrameHtml] = useState<string | null>(html);
  const frameId = boardMeta(frameHtml).id;
  const [parts, setParts] = useState(0);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<number | null>(null);
  const [zoom, setZoom] = useState(false);
  const [answer, setAnswer] = useState('');
  // How many parts are shown now: it climbs to what is due one part at a time (STEP_MS apart), never in one jump.
  const [shown, setShown] = useState(0);
  const lastStepAt = useRef(0);
  const lang = boardLang(html, callLang);
  const t = TEXT[lang];
  const due = Math.min(revealed, parts);
  const live = Math.min(shown, due);
  const at = view === null ? live : Math.min(view, live);

  useEffect(() => {
    const id = boardMeta(html).id;
    if (html && id && id === frameId) {
      // The same drawing, further along: into the frame without reloading it.
      if (ready) frameRef.current?.contentWindow?.postMessage({ board: 'content', html }, '*');
      return;
    }
    // A new drawing: back to "now", wait for its page to count its parts.
    setFrameHtml(html);
    setReady(false);
    setParts(0);
    setView(null);
    setShown(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html]);
  useEffect(() => {
    if (shown > due) { setShown(due); return; }
    if (shown === due) return;
    const wait = Math.max(0, lastStepAt.current + STEP_MS - Date.now());
    const timer = setTimeout(() => { lastStepAt.current = Date.now(); setShown((n) => Math.min(n + 1, due)); }, wait);
    return () => clearTimeout(timer);
  }, [shown, due]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const d = e.data as { board?: string; parts?: number };
      if (d?.board === 'ready') {
        setParts(Math.max(0, Math.min(20, Number(d.parts) || 0)));
        setReady(true);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  // The frame became ready after a newer version arrived: give it the latest one.
  useEffect(() => {
    if (ready && html && html !== frameHtml && boardMeta(html).id === frameId) frameRef.current?.contentWindow?.postMessage({ board: 'content', html }, '*');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  const post = useCallback(() => {
    // The frame is sandboxed (an opaque origin), so the message cannot name it; it carries only step numbers.
    frameRef.current?.contentWindow?.postMessage({ board: 'show', upto: at, focus: view === null ? at : view, zoom }, '*');
  }, [at, view, zoom]);
  useEffect(() => {
    if (ready) post();
  }, [ready, post]);

  const send = () => {
    const text = answer.trim();
    if (!text) return;
    onAnswer(text);
    setAnswer('');
  };
  const button = 'h-8 min-w-8 rounded-lg border border-[#e3e9f3] bg-white px-3 text-[13px] text-[#071530] hover:bg-[#eef4ff] disabled:opacity-40 disabled:hover:bg-white';
  const [back, fwd] = lang === 'ar' ? ['›', '‹'] : ['‹', '›'];
  const dir = lang === 'ar' ? 'rtl' : 'ltr';

  return (
    <section
      data-testid="smart-screen"
      data-lang={lang}
      data-parts={parts}
      data-step={at}
      data-state={html ? 'board' : drawing ? 'drawing' : 'empty'}
      lang={lang}
      aria-label={t.title}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl bg-white font-[IBM_Plex_Sans_Arabic,Source_Sans_3,sans-serif] text-[#0d1a33] ${className}`}
    >
      <div className="h-[5px] shrink-0 bg-[linear-gradient(90deg,#0056D2,#5b8fe6_70%,#d97706)]" aria-hidden="true" />
      {/* Header: the tools on the left, the board's name and the Enara logo at the top right (in both languages). */}
      <div dir="ltr" className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e3e9f3] px-3 py-2 sm:px-5">
        <div dir={dir} className="flex flex-nowrap gap-1.5 sm:gap-2" role="group" aria-label={t.title}>
          <button type="button" data-testid="smart-prev" aria-label={t.prev} className={button} disabled={at <= 1} onClick={() => setView(Math.max(1, at - 1))}>
            <span aria-hidden="true">{back}</span><span className="hidden sm:inline"> {t.prev}</span>
          </button>
          <button type="button" data-testid="smart-zoom" data-state={zoom ? 'on' : 'off'} className={`${button} whitespace-nowrap`} onClick={() => setZoom((z) => !z)}>
            <span className="sm:hidden" aria-hidden="true">{zoom ? '−' : '+'}</span><span className="hidden sm:inline">{zoom ? t.zoomOut : t.zoomIn}</span>
          </button>
          <button type="button" data-testid="smart-next" aria-label={t.next} className={button} disabled={view === null} onClick={() => setView(at + 1 >= live ? null : at + 1)}>
            <span className="hidden sm:inline">{t.next} </span><span aria-hidden="true">{fwd}</span>
          </button>
        </div>
        <div className="flex items-center gap-3 sm:gap-3.5">
          <div dir={dir} className={lang === 'ar' ? 'text-right' : 'text-left'}>
            {/* Owner, 12 Dec 2026: the name is set as large as the logo next to it, and no "Board" line under it; the step count
                shows only while there are steps. */}
            <h2 className="m-0 whitespace-nowrap text-[21px] font-extrabold leading-none tracking-tight text-[#071530] sm:text-[26px]">{t.title}</h2>
            {at > 0 && parts > 0 && (
              <small data-testid="smart-step-no" className="mt-1 block whitespace-nowrap text-[12px] leading-none text-[#55647d] sm:text-[13px]">
                {t.step(at, parts)}
              </small>
            )}
          </div>
          <span className="h-7 w-px bg-[#e3e9f3] sm:h-[30px]" aria-hidden="true" />
          <EnaraLogo className="h-7 text-[#071530] sm:h-9" />
        </div>
      </div>

      {/* The board: dotted paper; the drawing is built up inside its own sandboxed frame. */}
      <div
        dir={dir}
        data-testid="smart-board"
        className="relative flex min-h-0 flex-1 flex-col bg-[#f5f7fa] bg-[radial-gradient(rgba(0,86,210,.16)_1px,transparent_1.4px)] bg-[length:26px_26px] px-2 py-2 sm:px-5 sm:py-3"
      >
        {frameHtml ? (
          <iframe
            ref={frameRef}
            data-testid="smart-board-frame"
            srcDoc={frameHtml}
            // Its own script only (the server's page: the model's text escaped, its drawing sanitised); no access to this page.
            sandbox="allow-scripts"
            // Named for screen readers with aria-label, not title: a frame's title shows as a floating tooltip over the drawing wherever
            // the pointer rests (re-test, 7 Dec 2026).
            aria-label={t.title}
            className="min-h-0 w-full flex-1 border-0 bg-transparent"
          />
        ) : (
          <p data-testid="smart-board-empty" className="m-auto px-4 text-center text-[15px] text-[#55647d]">
            {drawing ? <span className="animate-pulse">{t.drawing}</span> : t.empty}
          </p>
        )}
        {view !== null && (
          <button type="button" data-testid="smart-now" onClick={() => setView(null)} className="absolute bottom-3 left-1/2 z-[3] -translate-x-1/2 rounded-full bg-[#0056D2] px-4 py-1.5 text-[13px] font-semibold text-white shadow">
            {t.now}
          </button>
        )}
      </div>

      {/* The learner's answer: sent to the tutor like something said. */}
      <form
        dir={dir}
        className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[#e3e9f3] px-3 py-2.5 sm:flex-nowrap sm:gap-3 sm:px-5"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {listening && (
          <span data-testid="smart-your-turn" role="status" className="w-full rounded-xl bg-[#15803d] px-3 py-2 text-center text-[14px] font-bold text-white sm:w-auto sm:whitespace-nowrap">
            {t.turn}
          </span>
        )}
        <input
          data-testid="smart-answer"
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder={t.write}
          aria-label={t.label}
          dir="auto"
          className="h-11 min-w-0 flex-1 rounded-xl border-[1.5px] border-dashed border-[#bcd3f7] bg-[#eef4ff] px-4 text-[15px] placeholder:text-[#55647d] focus:outline-none focus:ring-2 focus:ring-[#0056D2]"
        />
        <button type="submit" data-testid="smart-send" className="h-11 rounded-xl bg-[#0056D2] px-5 text-[15px] font-semibold text-white hover:bg-[#00419e]">
          {t.send}
        </button>
      </form>
    </section>
  );
};

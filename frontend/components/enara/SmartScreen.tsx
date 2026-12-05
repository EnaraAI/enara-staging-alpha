import React, { useEffect, useRef, useState } from 'react';
import { EnaraLogo } from '../brand/EnaraLogo';
import { boardStep, type Board, type BoardItem } from '../../services/smartBoard';

// smartScreen: the live tutor's board, next to the tutor (it replaces the Visual Aid panel). It changes as the tutor talks
// (each sentence's board steps apply when that sentence starts); the learner can step back, zoom, and write an answer, which
// reaches the tutor like something said.

const TEXT = {
  ar: {
    title: 'السبورة الذكية',
    fresh: 'درس جديد',
    step: (at: number, of: number) => `الخطوة ${num(at, 'ar')} من ${num(of, 'ar')}`,
    prev: '‹ السابقة',
    next: 'التالية ›',
    zoomIn: 'تكبير +',
    zoomOut: 'تصغير −',
    now: 'العودة إلى الآن',
    write: '✎ اكتب إجابتك هنا…',
    send: 'إرسال',
    turn: '🎤 دورك، المعلّم يستمع إليك',
    remember: 'تذكّر:',
    empty: 'سيكتب المعلّم هنا وهو يشرح.',
    label: 'إجابتك',
  },
  en: {
    title: 'Smart Board',
    fresh: 'New lesson',
    step: (at: number, of: number) => `Step ${at} of ${of}`,
    prev: '‹ Previous',
    next: 'Next ›',
    zoomIn: 'Zoom +',
    zoomOut: 'Zoom −',
    now: 'Back to now',
    write: '✎ Type your answer here…',
    send: 'Send',
    turn: '🎤 Your turn: your tutor is listening',
    remember: 'Remember:',
    empty: 'Your tutor writes here while explaining.',
    label: 'Your answer',
  },
} as const;

function num(n: number, lang: Board['lang']): string {
  return lang === 'ar' ? n.toLocaleString('ar-EG') : String(n);
}

function Marked({ text, mark }: { text: string; mark?: string }) {
  const at = mark ? text.indexOf(mark) : -1;
  if (!mark || at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span data-testid="smart-mark" className="rounded-lg bg-[#f8e3c8] px-2 text-[#8a4a04]">{mark}</span>
      {text.slice(at + mark.length)}
    </>
  );
}

function Item({ item, focused, lang }: { item: BoardItem; focused: boolean; lang: Board['lang'] }) {
  if (item.kind === 'step') {
    const ok = item.state === 'ok';
    return (
      <div data-testid="smart-step" data-state={ok ? 'ok' : focused ? 'now' : item.state ?? 'done'}>
        <div
          className={`relative z-[1] flex items-center gap-3 sm:gap-5 rounded-2xl px-3 sm:px-4 py-1 font-[Noto_Naskh_Arabic,IBM_Plex_Sans_Arabic,sans-serif] text-[1.7em] ${
            ok ? 'bg-[#ecfdf3] outline outline-2 outline-[#15803d]'
              : focused ? 'bg-white outline outline-2 outline-[#0056D2] shadow-[0_18px_34px_-22px_rgba(7,21,48,.55)]' : ''
          }`}
        >
          <span
            className={`grid h-7 w-7 flex-none place-items-center rounded-full font-[IBM_Plex_Sans_Arabic,sans-serif] text-sm font-semibold text-white ${
              ok ? 'bg-[#15803d]' : focused ? 'bg-[#0056D2]' : 'bg-[#5b8fe6]'
            }`}
          >
            {num(item.n, lang)}
          </span>
          <span dir="auto">
            <Marked text={item.text} mark={item.mark} />
            {ok && <span className="ms-3 font-[IBM_Plex_Sans_Arabic,sans-serif] text-[0.65em] font-bold text-[#15803d]">✓</span>}
          </span>
        </div>
        {item.note && <p className="relative z-[1] m-0 ms-12 sm:ms-[52px] text-[0.75em] font-medium text-[#0056D2]">{item.note}</p>}
      </div>
    );
  }
  if (item.kind === 'rule') {
    return (
      <div data-testid="smart-rule" className="relative z-[1] mt-1 flex items-center gap-2.5 rounded-2xl bg-[#071530] px-4 py-2.5 text-[0.85em] text-white">
        <span aria-hidden="true">💡</span>
        <span><b className="text-[#fbbf24]">{TEXT[lang].remember}</b> {item.text}</span>
      </div>
    );
  }
  if (item.kind === 'point') {
    return (
      <div data-testid="smart-point" className={`relative z-[1] flex items-start gap-3 rounded-xl px-3 py-1 text-[1.05em] ${focused ? 'bg-white outline outline-2 outline-[#0056D2]' : ''}`}>
        <span className="mt-[0.55em] h-2.5 w-2.5 flex-none rounded-full bg-[#d97706]" aria-hidden="true" />
        <span>{item.text}</span>
      </div>
    );
  }
  if (item.kind === 'image') {
    return <img data-testid="smart-image" src={item.src} alt={item.alt} className="relative z-[1] max-h-[55%] max-w-full self-center rounded-xl bg-white object-contain" />;
  }
  return (
    <iframe data-testid="smart-html" srcDoc={item.html} sandbox="" title={item.alt || 'Drawing'} className="relative z-[1] min-h-[240px] w-full flex-1 rounded-xl border-0 bg-white" />
  );
}

export const SmartScreen: React.FC<{
  // Every board so far in this call, oldest first (the last one is "now").
  boards: Board[];
  // The tutor has finished and is listening: the learner's turn.
  listening: boolean;
  onAnswer: (text: string) => void;
  className?: string;
}> = ({ boards, listening, onAnswer, className = '' }) => {
  const [view, setView] = useState<number | null>(null);
  const [zoom, setZoom] = useState(false);
  const [answer, setAnswer] = useState('');
  const latest = boards.length - 1;
  const at = view === null ? latest : Math.min(view, latest);
  const board: Board = boards[at] ?? { items: [], lang: 'en' };
  const lang = board.lang;
  const t = TEXT[lang];
  const step = boardStep(board);
  const boardRef = useRef<HTMLDivElement>(null);

  // A new board while looking back: stay where the learner is (the "Back to now" button shows).
  useEffect(() => {
    if (view !== null && view >= latest) setView(null);
  }, [latest, view]);
  useEffect(() => {
    const el = boardRef.current;
    if (el && view === null) el.scrollTop = el.scrollHeight;
  }, [board, view]);

  const send = () => {
    const text = answer.trim();
    if (!text) return;
    onAnswer(text);
    setAnswer('');
  };
  const nextLabel = <><span className="sm:hidden" aria-hidden="true">{lang === 'ar' ? '‹' : '›'}</span><span className="hidden sm:inline">{t.next}</span></>;
  const button = 'h-8 min-w-8 rounded-lg border border-[#e3e9f3] bg-white px-3 text-[13px] text-[#071530] hover:bg-[#eef4ff] disabled:opacity-40 disabled:hover:bg-white';

  return (
    <section
      data-testid="smart-screen"
      data-lang={lang}
      lang={lang}
      aria-label={t.title}
      className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl bg-white font-[IBM_Plex_Sans_Arabic,Source_Sans_3,sans-serif] text-[#0d1a33] ${className}`}
    >
      <div className="h-[5px] shrink-0 bg-[linear-gradient(90deg,#0056D2,#5b8fe6_70%,#d97706)]" aria-hidden="true" />
      {/* Header: the tools on the left, the board's name and the Enara logo at the top right (in both languages). */}
      <div dir="ltr" className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e3e9f3] px-3 py-2 sm:px-5">
        <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className="flex flex-wrap gap-1.5 sm:gap-2" role="group" aria-label={t.title}>
          <button type="button" data-testid="smart-prev" aria-label={t.prev.replace(/[‹›]/g, '').trim()} className={button} disabled={at <= 0} onClick={() => setView(Math.max(0, at - 1))}>
            <span className="sm:hidden" aria-hidden="true">{lang === 'ar' ? '›' : '‹'}</span><span className="hidden sm:inline">{t.prev}</span>
          </button>
          <button type="button" data-testid="smart-zoom" data-state={zoom ? 'on' : 'off'} className={`${button} hidden sm:block`} onClick={() => setZoom((z) => !z)}>{zoom ? t.zoomOut : t.zoomIn}</button>
          {view === null ? (
            <button type="button" data-testid="smart-next" aria-label={t.next.replace(/[‹›]/g, '').trim()} className={button} disabled>{nextLabel}</button>
          ) : (
            <button type="button" data-testid="smart-next" aria-label={t.next.replace(/[‹›]/g, '').trim()} className={button} onClick={() => setView(at + 1 >= latest ? null : at + 1)}>{nextLabel}</button>
          )}
        </div>
        <div className="flex items-center gap-3 sm:gap-3.5">
          <div dir={lang === 'ar' ? 'rtl' : 'ltr'} className={lang === 'ar' ? 'text-right' : 'text-left'}>
            <h2 className="m-0 whitespace-nowrap text-[15px] font-bold leading-tight text-[#071530] sm:text-[17px]">{t.title}</h2>
            <small data-testid="smart-step-no" className="whitespace-nowrap text-[12px] text-[#55647d] sm:text-[13px]">
              {view !== null && latest > 0 ? `${num(at + 1, lang)} / ${num(latest + 1, lang)} · ` : ''}
              {step ? t.step(step.at, step.of) : t.fresh}
            </small>
          </div>
          <span className="h-7 w-px bg-[#e3e9f3] sm:h-[30px]" aria-hidden="true" />
          <EnaraLogo className="h-7 text-[#071530] sm:h-9" />
        </div>
      </div>

      {/* The board itself: dotted paper, written in the lesson's language. */}
      <div
        ref={boardRef}
        dir={lang === 'ar' ? 'rtl' : 'ltr'}
        data-testid="smart-board"
        className={`relative flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto bg-[#f5f7fa] px-3.5 py-4 sm:px-9 sm:py-5 bg-[radial-gradient(rgba(0,86,210,.16)_1px,transparent_1.4px)] bg-[length:26px_26px] ${
          zoom ? 'text-[24px] sm:text-[28px]' : 'text-[16px] sm:text-[20px]'
        }`}
      >
        {board.praise && (
          <div data-testid="smart-praise" className="absolute end-4 top-4 z-[2] rounded-full bg-[#15803d] px-4 py-1.5 text-[17px] font-bold text-white sm:end-7">
            {board.praise}
          </div>
        )}
        {board.title && <p className="m-0 text-[0.95em] font-medium text-[#55647d]">{board.title}</p>}
        {board.items.length === 0 && !board.title && <p className="m-auto text-[0.85em] text-[#55647d]">{t.empty}</p>}
        {board.items.map((item, i) => (
          <Item key={i} item={item} focused={board.focus === i} lang={lang} />
        ))}
        {view !== null && (
          <button type="button" data-testid="smart-now" onClick={() => setView(null)} className="sticky bottom-0 z-[3] mt-auto self-center rounded-full bg-[#0056D2] px-4 py-1.5 text-[13px] font-semibold text-white shadow">
            {t.now}
          </button>
        )}
      </div>

      {/* The learner's answer: sent to the tutor like something said. */}
      <form
        dir={lang === 'ar' ? 'rtl' : 'ltr'}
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
          placeholder={board.prompt ? `✎ ${board.prompt}` : t.write}
          aria-label={board.prompt || t.label}
          dir="auto"
          className={`h-11 min-w-0 flex-1 rounded-xl px-4 text-[15px] placeholder:text-[#55647d] focus:outline-none focus:ring-2 focus:ring-[#0056D2] ${
            board.prompt ? 'border-2 border-[#0056D2] bg-white placeholder:font-semibold placeholder:text-[#0056D2]' : 'border-[1.5px] border-dashed border-[#bcd3f7] bg-[#eef4ff]'
          }`}
        />
        <button type="submit" data-testid="smart-send" className="h-11 rounded-xl bg-[#0056D2] px-5 text-[15px] font-semibold text-white hover:bg-[#00419e]">
          {t.send}
        </button>
      </form>
    </section>
  );
};

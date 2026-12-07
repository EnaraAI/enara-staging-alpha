import React from 'react';
import { Mic, MicOff } from 'lucide-react';
import { micMessage } from '../../services/micCheck';
import type { MicProblem } from '../MicCheck';

// Live tutor without a microphone (owner, 7 Dec 2026): a computer with no microphone, or a refused one, no longer stops the
// call. The call starts (the tutor's face, voice and the smart board as usual), the learner types in the board's answer box,
// and this small notice says so, in both languages, with a button to try the microphone again (no restart: the call goes on).

export const MIC_OFF_TEXT = {
  en: { title: 'Microphone off: you can type your answers', retry: 'Try the microphone again', trying: 'Checking the microphone…' },
  ar: { title: 'الميكروفون مُغلَق: يمكنك كتابة إجاباتك', retry: 'جرّب الميكروفون مرة أخرى', trying: 'جاري فحص الميكروفون…' },
} as const;

export const MicOffNotice: React.FC<{
  /** Why the microphone is off (the probe's or the voice's error). */
  problem: MicProblem;
  onRetry: () => void;
  /** A retry is running. */
  retrying?: boolean;
  /** Extra action (the LMS frame blocks the microphone: "Open in a new tab"). */
  extra?: React.ReactNode;
}> = ({ problem, onRetry, retrying = false, extra }) => {
  const en = MIC_OFF_TEXT.en;
  const ar = MIC_OFF_TEXT.ar;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="live-mic-off"
      data-problem={problem}
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 sm:px-5 py-1.5 bg-amber-100 text-slate-900 text-xs sm:text-sm shrink-0"
    >
      <MicOff size={16} aria-hidden="true" className="shrink-0 text-amber-700" />
      <p className="m-0 font-bold">
        {en.title} · <span lang="ar" dir="rtl">{ar.title}</span>
      </p>
      <p data-testid="live-mic-off-reason" className="m-0 text-slate-600">
        ({micMessage(problem, 'en').title} · <span lang="ar" dir="rtl">{micMessage(problem, 'ar').title}</span>)
      </p>
      <button
        type="button"
        data-testid="live-mic-retry"
        disabled={retrying}
        onClick={onRetry}
        className="ms-auto flex items-center gap-1.5 h-8 px-3 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-700 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
      >
        <Mic size={14} aria-hidden="true" />
        <span>{retrying ? en.trying : en.retry}</span>
        <span lang="ar" dir="rtl">· {retrying ? ar.trying : ar.retry}</span>
      </button>
      {extra}
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { createIntegrityRecorder, type IntegrityRecorder } from '../services/examIntegrity';
import { sendIntegrityBatch } from '../services/apiService';

// Exam integrity on the exam pages (docs/lms/ANTI_CHEAT.md): records while an attempt is open, for schools with the switch on
// (start-attempt response `integrity.enabled`). Nothing changes for the student's answers, timing or grade.

export interface ExamIntegrityHandle {
  /** A question was shown (one-question pages). */
  opened(questionId: string): void;
  /** An answer was chosen (no length) or written (its length). */
  answered(questionId: string, answerLength?: number): void;
  /** One-page tests: a question element to watch; it counts as opened when most of it comes into view. */
  watch(questionId: string): (el: HTMLElement | null) => void;
  /** The attempt was submitted: record the end and send the rest. */
  submitted(): void;
  readonly enabled: boolean;
}

export function useExamIntegrity(attemptId: string | null | undefined, enabled: boolean): ExamIntegrityHandle {
  const recorder = useRef<IntegrityRecorder | null>(null);
  const observer = useRef<IntersectionObserver | null>(null);
  const watched = useRef(new Map<Element, string>());
  const on = Boolean(attemptId && enabled);

  useEffect(() => {
    if (!on || !attemptId) return;
    const r = createIntegrityRecorder(attemptId, sendIntegrityBatch);
    recorder.current = r;
    if (typeof IntersectionObserver !== 'undefined') {
      observer.current = new IntersectionObserver((entries) => {
        for (const e of entries) {
          const id = watched.current.get(e.target);
          if (!id || !e.isIntersecting) continue;
          // Most of the question is on screen, or it fills most of the screen (a question taller than the screen).
          const viewH = e.rootBounds?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 0);
          if (e.intersectionRatio >= 0.6 || (viewH > 0 && e.intersectionRect.height >= 0.6 * viewH)) recorder.current?.questionOpened(id);
        }
      }, { threshold: [0, 0.25, 0.6, 1] });
      for (const el of watched.current.keys()) observer.current.observe(el);
    }
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      r.stop('left');
      if (recorder.current === r) recorder.current = null;
    };
  }, [on, attemptId]);

  const watchers = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const watch = useCallback((questionId: string) => {
    let fn = watchers.current.get(questionId);
    if (fn) return fn;
    let last: HTMLElement | null = null;
    fn = (el: HTMLElement | null) => {
      if (last) { observer.current?.unobserve(last); watched.current.delete(last); }
      last = el;
      if (el) { watched.current.set(el, questionId); observer.current?.observe(el); }
    };
    watchers.current.set(questionId, fn);
    return fn;
  }, []);

  return useMemo<ExamIntegrityHandle>(() => ({
    opened: (id) => recorder.current?.questionOpened(id),
    answered: (id, len) => recorder.current?.questionAnswered(id, len),
    watch,
    submitted: () => recorder.current?.stop('submitted'),
    get enabled() { return on; },
  }), [on, watch]);
}

/** One line under the test's header when recording is on: what is noted and what never is. */
export const IntegrityNotice: React.FC<{ lang: 'ar' | 'en' }> = ({ lang }) => (
  <p data-testid="exam-integrity-notice" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang} className="text-xs text-slate-500 leading-relaxed m-0">
    {lang === 'ar'
      ? 'حرصًا على عدالة الاختبار، تسجّل هذه الصفحة مغادرتك لها ولصق النصوص أو نسخها (دون محتواها). لا تُستخدم الكاميرا ولا الميكروفون.'
      : 'To keep tests fair, this page notes when you leave it and when you paste or copy text (never the text itself). No camera or microphone is used.'}
  </p>
);

import React, { useEffect, useState } from 'react';
import { Check, Loader2, RotateCw, X } from 'lucide-react';
import { answerReview, fetchDueReviews, fetchMe, type ReviewQuestion } from '../../services/apiService';
import { toast } from '../../services/toastService';
import { quickReviewText } from '../../services/quickReviewText';
import { textDir, type StudentLang } from '../../services/studentTestText';

interface QuickReviewProps {
  onClose: (answered: number) => void;
}

// Spaced review: questions the student missed before, one at a time, and short practice questions (kind "practice"; exam
// integrity step 8 asks them, which the learner is never told). In the learner's screen language (uiLanguage): English, or
// Arabic right to left (services/quickReviewText.ts).
export const QuickReview: React.FC<QuickReviewProps> = ({ onClose }) => {
  const [items, setItems] = useState<ReviewQuestion[] | null>(null);
  const [lang, setLang] = useState<StudentLang | null>(null);
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ correct: boolean; answer: string; explanation: string; nextInDays: number | null } | null>(null);
  const [rightCount, setRightCount] = useState(0);
  const t = quickReviewText(lang ?? 'en');

  useEffect(() => {
    // The language first (so nothing shows in the wrong one), then the questions.
    const me = fetchMe().then((m: any) => (m?.uiLanguage === 'ar' ? 'ar' : 'en') as StudentLang).catch(() => 'en' as StudentLang);
    Promise.all([me, fetchDueReviews()])
      .then(([l, r]) => { setLang(l); setItems(r.items); })
      .catch(async (err) => {
        const tt = quickReviewText(await me);
        toast.error(tt.unavailable, err instanceof Error ? err.message : tt.unavailableBody);
        onClose(0);
      });
  }, []);

  const item = items?.[index];
  const done = items !== null && index >= items.length;
  const practice = item?.kind === 'practice';

  const submit = async (answer: string | number) => {
    if (!item || busy) return;
    setBusy(true);
    try {
      const result = await answerReview(item.id, answer);
      setFeedback(result);
      if (result.correct) setRightCount(n => n + 1);
    } catch (err) {
      toast.error(t.checkFailed, err instanceof Error ? err.message : t.tryAgain);
    } finally {
      setBusy(false);
    }
  };

  const next = () => {
    setFeedback(null);
    setTyped('');
    setIndex(i => i + 1);
  };

  const qDir = (text: string) => textDir(text, t.dir);

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/50" role="dialog" aria-modal="true" aria-labelledby="quick-review-title" data-testid="quick-review">
      <div lang={t.lang} dir={t.dir} className="w-full max-w-lg bg-white rounded-xl shadow-xl flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between gap-2 px-6 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <h2 id="quick-review-title" className="m-0 text-lg font-bold text-slate-900">{t.title}</h2>
            {items && !done && (
              <p className="m-0 text-sm text-slate-600" data-testid="quick-review-position">
                {t.position(index + 1, items.length)}
                {practice && <> · <span className="font-semibold text-teal-700" data-testid="quick-review-practice">{t.practice}</span></>}
                {/* The topic (often "CODE · title") in its title's direction, so its own "·" stays inside it. */}
                {item?.topic ? <> · <bdi dir={qDir(item.topic.replace(/^[A-Za-z0-9._-]+\s*·\s*/, ''))}>{item.topic}</bdi></> : null}
              </p>
            )}
          </div>
          <button onClick={() => onClose(index)} aria-label={t.closeAria} className="shrink-0 p-2 rounded-md text-slate-500 hover:bg-slate-100">
            <X size={18} />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex flex-col gap-4">
          {items === null && <Loader2 className="animate-spin text-teal-600 self-center" aria-label={t.loading} />}

          {done && (
            <div className="text-center flex flex-col gap-2 py-4" data-testid="quick-review-done">
              <p className="m-0 text-3xl font-extrabold text-slate-900" dir="ltr">{rightCount}/{items!.length}</p>
              <p className="m-0 text-slate-600">
                {items!.length === 0 ? t.nothing : t.done(items!.some(i => i.kind !== 'practice'))}
              </p>
            </div>
          )}

          {item && !done && (
            <>
              <p className="m-0 text-lg font-semibold text-slate-900" dir={qDir(item.question)} data-testid="quick-review-question">{item.question}</p>
              {item.options ? (
                <div className="flex flex-col gap-2">
                  {item.options.map((opt, i) => (
                    <button
                      key={i}
                      disabled={busy || !!feedback}
                      onClick={() => submit(i)}
                      dir="auto"
                      className="text-start px-4 py-3 rounded-md border border-slate-300 hover:border-teal-600 hover:bg-teal-50 disabled:opacity-70 disabled:hover:bg-white"
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              ) : (
                <form
                  onSubmit={e => { e.preventDefault(); if (typed.trim()) submit(typed.trim()); }}
                  className="flex gap-2"
                >
                  <label htmlFor="review-answer" className="sr-only">{t.answerLabel}</label>
                  <input
                    id="review-answer"
                    value={typed}
                    onChange={e => setTyped(e.target.value)}
                    disabled={busy || !!feedback}
                    dir="auto"
                    className="flex-1 min-w-0 h-11 px-3 rounded-md border border-slate-300"
                    placeholder={t.answerLabel}
                  />
                  <button type="submit" disabled={busy || !!feedback || !typed.trim()} className="shrink-0 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-md px-4 h-11 disabled:opacity-50">
                    {t.check}
                  </button>
                </form>
              )}

              {feedback && (
                <div role="status" className={`rounded-lg p-4 border ${feedback.correct ? 'bg-green-50 border-green-200' : 'bg-orange-50 border-orange-200'}`}>
                  <p className={`m-0 font-bold flex items-center gap-1.5 ${feedback.correct ? 'text-green-800' : 'text-orange-800'}`}>
                    {feedback.correct ? <Check size={16} aria-hidden="true" /> : <RotateCw size={16} aria-hidden="true" />}
                    {feedback.correct ? t.right(feedback.nextInDays, practice) : t.wrong(feedback.nextInDays !== null)}
                  </p>
                  {!feedback.correct && <p className="m-0 mt-1 text-sm text-slate-800">{t.answer}<strong dir="auto">{feedback.answer}</strong></p>}
                  {feedback.explanation && <p className="m-0 mt-1 text-sm text-slate-700" dir="auto">{feedback.explanation}</p>}
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 flex justify-end">
          {done || items === null ? (
            <button onClick={() => onClose(index)} className="bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-md px-4 h-10">{t.close}</button>
          ) : (
            <button onClick={next} disabled={!feedback} className="bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-md px-4 h-10 disabled:opacity-50">
              {index + 1 < (items?.length || 0) ? t.next : t.finish}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

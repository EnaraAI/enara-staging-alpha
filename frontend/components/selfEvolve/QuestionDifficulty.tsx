import React from 'react';
import type { QuestionDifficulty } from '../../services/apiService';

// Self-evolving loops 2 and 4 (switches itemCalibration, mistakePatterns; docs/tutor/SELF_EVOLVING_PLAN.md): how hard each question turned
// out to be, measured from answers (this school's, or every school's for a shared question), plain notes for the ones worth a second look,
// and the wrong answer students chose most.

const LEVEL: Record<string, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };
const TAG: Record<string, string> = { easier: 'easier than tagged', harder: 'harder than tagged', as_tagged: 'as tagged' };
export const FLAG_TEXT: Record<string, string> = {
  too_easy: 'Almost everyone gets it right',
  too_hard: 'Almost no one gets it right',
  negative_discrimination: 'Stronger students get it wrong more often than others: check the answer key and the wording',
};

/** One line for a question or a bank item. */
export const DifficultyLine: React.FC<{ d: QuestionDifficulty }> = ({ d }) => (
  <span data-testid="difficulty-line" data-level={d.level ?? 'unmeasured'}>
    {d.measured && d.level
      ? <>{LEVEL[d.level]}{d.comparedToTag && d.comparedToTag !== 'as_tagged' ? ` (${TAG[d.comparedToTag]})` : ''} · {d.pValue !== null ? `${Math.round(d.pValue * 100)}% right` : ''} · {d.n} answers{d.scope === 'pooled' ? ` from ${d.schools} schools` : ''}</>
      : <>Not measured yet: {d.n} answer{d.n === 1 ? '' : 's'} so far (30 needed)</>}
    {d.flags.map((f) => <span key={f} data-testid="difficulty-flag" data-flag={f} className="block text-amber-700">{FLAG_TEXT[f]}</span>)}
  </span>
);

/** The "Question difficulty" section of an assessment's results. Renders nothing when no question has a measured value or count. */
type CommonWrong = { option: string; learners: number; share: number | null };
export const QuestionDifficultyList: React.FC<{ questions: { questionId: string; text: string; difficulty?: QuestionDifficulty; commonWrong?: CommonWrong }[] }> = ({ questions }) => {
  const rows = questions.filter((q) => q.difficulty || q.commonWrong);
  if (!rows.length) return null;
  return (
    <div className="space-y-3 mt-8" data-testid="question-difficulty">
      <h4 className="text-sm font-bold text-slate-900">Question difficulty</h4>
      <p className="text-xs text-slate-500">Measured from students' answers, with each student's overall level taken into account. Updated every night.</p>
      <ul className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
        {rows.map((q, i) => (
          <li key={q.questionId} className="px-4 py-3 text-sm" data-testid="question-difficulty-row" data-question={q.questionId}>
            <p className="font-medium text-slate-900 line-clamp-2" dir="auto">{i + 1}. {q.text}</p>
            {q.difficulty && <p className="text-xs text-slate-600 mt-1"><DifficultyLine d={q.difficulty} /></p>}
            {q.commonWrong && (
              <p className="text-xs text-slate-600 mt-1" data-testid="common-wrong">
                Most common wrong answer: <bdi className="font-semibold">{q.commonWrong.option}</bdi> ({q.commonWrong.learners} student{q.commonWrong.learners === 1 ? '' : 's'}{q.commonWrong.share !== null ? `, ${Math.round(q.commonWrong.share * 100)}% of those who answered` : ''})
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
};

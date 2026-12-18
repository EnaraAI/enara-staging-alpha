import React, { useEffect, useState } from 'react';
import { fetchExplanationCards, setExplanationCard, type ExplanationCardView } from '../../services/apiService';
import { toast } from '../../services/toastService';

// Self-evolving loop 3 (switch explainCards; docs/tutor/SELF_EVOLVING_PLAN.md §3): explanations that helped learners fix a mistake,
// rewritten as general cards and checked by an AI review. A published card (it also worked for enough learners) is used by the tutor
// with no approval; a teacher can stop any card for their school at any time, and start it again. A card that is only suggested is
// used here once a teacher turns it on.
// Renders nothing while the switch is off or there is no card.
export const ExplanationCards: React.FC<{ spark?: boolean }> = ({ spark }) => {
  const [cards, setCards] = useState<ExplanationCardView[] | null>(null);
  const load = () => fetchExplanationCards().then((r) => setCards(r.cards)).catch(() => setCards([]));
  useEffect(() => { load(); }, []);
  if (!cards?.length) return null;
  const set = async (id: string, on: boolean) => {
    try { await setExplanationCard(id, on); load(); } catch (e) { toast.error('Not saved', String((e as Error).message ?? e)); }
  };
  return (
    <section className={spark ? 'sp-stack' : 'border border-slate-200 rounded-xl p-4 space-y-3 bg-white'} data-testid="explanation-cards">
      <div>
        <h2 className="font-semibold">Explanations that worked</h2>
        <p className={spark ? 'sp-meta' : 'text-sm text-slate-600'}>After these explanations, students who had made the mistake got the next question right on their own more often than expected. A card passed an AI check and is used by the tutor with your students on its own; you can stop any card for your school at any time.</p>
      </div>
      <ul className="space-y-3">
        {cards.map((c) => (
          <li key={c.id} className="border border-slate-100 rounded-lg p-3 space-y-2" data-testid="explanation-card" data-card={c.id}>
            <p className="text-xs text-slate-500">{[c.objectiveCode, c.objectiveTitle].filter(Boolean).join(' · ')} · Mistake: {c.mistake}{c.uses ? ` · used ${c.uses} times` : ''}</p>
            <p className="text-sm text-slate-900 whitespace-pre-wrap" dir={c.language === 'ar' ? 'rtl' : 'ltr'}>{c.text}</p>
            <div className="flex gap-2" dir="ltr">
              {c.live
                ? <><span className="text-xs font-semibold text-emerald-700" data-testid="card-state">In use with your students</span><button className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold" onClick={() => set(c.id, false)}>Stop</button></>
                : <><span className="text-xs font-semibold text-slate-500" data-testid="card-state">{c.stopped ? 'Stopped for your school' : 'Not used yet: not enough students so far'}</span><button className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold" onClick={() => set(c.id, true)}>{c.stopped ? 'Start again' : 'Turn on'}</button></>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
};

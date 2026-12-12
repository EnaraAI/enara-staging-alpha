import React from 'react';
import { ArrowRight, Check, MessageCircle, RotateCcw, Sparkles, TrendingUp } from 'lucide-react';
import type { KnowledgeMapObjective, MasteryStatus } from '../services/apiService';

// The student's own progress page, in plain words (student view only; a
// teacher looking at a student keeps the detailed map). Three groups instead
// of five levels, one clear "do this next", no codes or percentages on the
// page. The details (estimate, answers behind it) open from each skill.

type Group = 'practise' | 'got' | 'new';
const groupOf = (o: KnowledgeMapObjective): Group =>
  o.masteryStatus === 'mastered' || o.masteryStatus === 'proficient' ? 'got' : o.masteryStatus === 'not_assessed' ? 'new' : 'practise';

// Three steps: 1 just started, 2 almost there, 3 got it.
const STEPS: Record<MasteryStatus, number> = { not_assessed: 0, emerging: 1, developing: 2, proficient: 3, mastered: 3 };
const STEP_WORD: Record<MasteryStatus, string> = { not_assessed: 'Not started', emerging: 'Just started', developing: 'Almost there', proficient: 'Got it', mastered: 'Got it' };

const Meter: React.FC<{ status: MasteryStatus }> = ({ status }) => {
  const n = STEPS[status];
  const color = n === 3 ? 'bg-emerald-500' : n > 0 ? 'bg-amber-400' : 'bg-slate-200';
  return (
    <span className="inline-flex items-center gap-2" aria-label={STEP_WORD[status]}>
      <span className="inline-flex gap-1" aria-hidden="true">
        {[1, 2, 3].map((i) => <span key={i} className={`h-2 w-6 rounded-full ${i <= n ? color : 'bg-slate-200'}`} />)}
      </span>
      <span className="text-xs font-semibold text-slate-600 whitespace-nowrap">{STEP_WORD[status]}</span>
    </span>
  );
};

const Title: React.FC<{ o: KnowledgeMapObjective; big?: boolean }> = ({ o, big }) => (
  <span className="min-w-0">
    <span className={`block font-semibold text-slate-900 ${big ? 'text-xl' : ''}`}>{o.title}</span>
    {o.translations?.ar?.title && <span className="block text-left text-sm text-slate-600" dir="rtl" lang="ar">{o.translations.ar.title}</span>}
  </span>
);

export const StudentProgressSimple: React.FC<{
  objectives: KnowledgeMapObjective[];
  plan: any[];
  recs: any[];
  improving?: Set<string>;
  spark: boolean;
  onOpen: (o: KnowledgeMapObjective) => void;
  onPractise: (o: KnowledgeMapObjective, interventionId?: string) => void;
  onCheck: (o: KnowledgeMapObjective) => void;
}> = ({ objectives, plan, recs, improving, spark, onOpen, onPractise, onCheck }) => {
  const by = (g: Group) => objectives.filter((o) => groupOf(o) === g);
  const practise = by('practise').sort((a, b) => Number(b.isGap) - Number(a.isGap) || (a.masteryEstimate ?? 0) - (b.masteryEstimate ?? 0));
  const got = by('got');
  const fresh = by('new').sort((a, b) => Number(b.readyToLearn) - Number(a.readyToLearn));
  // Progress map: skills whose review is due (a skill learned before that is time to check again).
  const review = objectives.filter((o) => o.reviewDue === true);
  const find = (id?: string) => objectives.find((o) => o.id === id);

  // One thing to do now: the teacher's ask first, then a suggestion, then the weakest skill, then something new.
  const teacherAsk = plan.find((i) => i.assignedBy === 'teacher' && i.status !== 'completed' && find(i.objectiveId));
  const suggested = recs.find((r) => ['practise', 'review_prerequisite'].includes(r.type) && find(r.objectiveId));
  const next = find(teacherAsk?.objectiveId) ?? find(suggested?.objectiveId) ?? practise[0] ?? fresh[0] ?? null;
  const why = teacherAsk ? `Your teacher asked you to practise this${teacherAsk.note ? `: ${teacherAsk.note}` : '.'}`
    : next && groupOf(next) === 'practise' ? 'Your answers show this one needs a bit more practice.'
    : next ? "You haven't tried this one yet. A quick check shows where you are." : '';
  const after = [...practise, ...fresh].filter((o) => o.id !== next?.id).slice(0, 2);

  const card = spark ? 'sp-card' : 'bg-white border border-slate-200 rounded-2xl';
  const primary = spark ? 'sp-btn primary' : 'inline-flex items-center gap-2 h-11 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold';
  const secondary = spark ? 'sp-btn secondary' : 'inline-flex items-center gap-2 h-11 px-5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-semibold text-slate-800';
  const link = `text-sm font-semibold hover:underline ${spark ? '' : 'text-indigo-700'}`;
  const linkStyle = spark ? { color: 'var(--primary)' } : undefined;
  const total = objectives.length;
  const seg = (n: number, c: string) => n > 0 && <span className={`${c} h-full`} style={{ width: `${(n / total) * 100}%` }} />;

  const Row: React.FC<{ o: KnowledgeMapObjective }> = ({ o }) => {
    const g = groupOf(o);
    return (
      <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <button onClick={() => onOpen(o)} className="flex-1 min-w-[12rem] text-left hover:underline decoration-slate-300 underline-offset-4">
          <Title o={o} />
        </button>
        {o.reviewDue && <span className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700" data-testid="review-due"><RotateCcw size={14} aria-hidden="true" /> Review due</span>}
        {improving?.has(o.id) && <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700"><TrendingUp size={14} aria-hidden="true" /> Getting better</span>}
        <Meter status={o.masteryStatus} />
        {g === 'practise' && <button onClick={() => onPractise(o)} className={link} style={linkStyle}>Practise</button>}
        {g === 'new' && <button onClick={() => onCheck(o)} className={link} style={linkStyle}>Try it</button>}
        {g === 'got' && !o.needsVerification && o.reviewDue && <button onClick={() => onCheck(o)} className={link} style={linkStyle}>Review now</button>}
        {g === 'got' && o.needsVerification && <button onClick={() => onCheck(o)} className={link} style={linkStyle}>Check again</button>}
      </li>
    );
  };
  const Group: React.FC<{ title: string; hint: string; list: KnowledgeMapObjective[]; dot: string }> = ({ title, hint, list, dot }) =>
    list.length ? (
      <section className={`${card} p-5`}>
        <h2 className="m-0 flex items-center gap-2 text-lg font-bold text-slate-900"><span className={`h-3 w-3 rounded-full ${dot}`} aria-hidden="true" />{title} <span className="text-slate-500 font-semibold">({list.length})</span></h2>
        <p className="m-0 mt-1 text-sm text-slate-600">{hint}</p>
        <ul className="m-0 mt-2 p-0 list-none divide-y divide-slate-100">{list.map((o) => <Row key={o.id} o={o} />)}</ul>
      </section>
    ) : null;

  return (
    <div className="space-y-5" data-testid="student-progress-simple">
      <section className={`${card} p-5`}>
        <p className="m-0 text-2xl font-bold text-slate-900">You've got <span className="text-emerald-700">{got.length}</span> of {total} skills</p>
        <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`${got.length} got it, ${practise.length} practising, ${fresh.length} not started`}>
          {seg(got.length, 'bg-emerald-500')}{seg(practise.length, 'bg-amber-400')}{seg(fresh.length, 'bg-slate-300')}
        </div>
        <p className="m-0 mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-700">
          <span><span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500 mr-1.5" aria-hidden="true" />Got it {got.length}</span>
          <span><span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400 mr-1.5" aria-hidden="true" />Keep practising {practise.length}</span>
          <span><span className="inline-block h-2.5 w-2.5 rounded-full bg-slate-300 mr-1.5" aria-hidden="true" />Not started {fresh.length}</span>
        </p>
      </section>

      {next ? (
        <section className={`${card} p-5 border-indigo-200`} style={{ borderColor: '#c7d2fe', background: '#f5f7ff' }} aria-labelledby="do-next">
          <p id="do-next" className={`m-0 flex items-center gap-2 text-sm font-bold uppercase tracking-wide ${spark ? "" : "text-indigo-700"}`} style={linkStyle}><Sparkles size={16} aria-hidden="true" /> Do this next</p>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <Title o={next} big />
              <p className="m-0 mt-1 text-slate-700">{why}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {groupOf(next) === 'new'
                ? <button onClick={() => onCheck(next)} className={primary}>Try a quick check <ArrowRight size={16} aria-hidden="true" /></button>
                : <>
                    <button onClick={() => onPractise(next, teacherAsk?.id)} className={primary}><MessageCircle size={16} aria-hidden="true" /> Practise with the tutor</button>
                    <button onClick={() => onCheck(next)} className={secondary}>Quick check</button>
                  </>}
            </div>
          </div>
          {after.length > 0 && <p className="m-0 mt-3 text-sm text-slate-600">After that: {after.map((o) => o.title).join(' · ')}</p>}
        </section>
      ) : (
        <section className={`${card} p-5`}>
          <p className="m-0 flex items-center gap-2 text-lg font-bold text-emerald-800"><Check size={20} aria-hidden="true" /> Great work: you've got every skill so far.</p>
          <p className="m-0 mt-1 text-slate-700">A quick check now and then keeps them fresh.</p>
        </section>
      )}

      {review.length > 0 && (
        <section className={`${card} p-5`} data-testid="review-today" aria-labelledby="review-today-title">
          <h2 id="review-today-title" className="m-0 flex items-center gap-2 text-lg font-bold text-slate-900"><RotateCcw size={18} aria-hidden="true" /> Time to review <span className="text-slate-500 font-semibold">({review.length})</span></h2>
          <p className="m-0 mt-1 text-sm text-slate-600">A short check keeps what you learned. These are due now.</p>
          <ul className="m-0 mt-2 p-0 list-none divide-y divide-slate-100">
            {review.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <button onClick={() => onOpen(o)} className="flex-1 min-w-[12rem] text-left hover:underline decoration-slate-300 underline-offset-4"><Title o={o} /></button>
                <button onClick={() => onCheck(o)} className={secondary}>Review now</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Group title="Keep practising" hint="You've started these. A little more practice and you'll have them." list={practise} dot="bg-amber-400" />
      <Group title="Not started" hint="Coming up in your lessons." list={fresh} dot="bg-slate-300" />
      <Group title="Got it" hint="Well done. Tap a skill to see how you did." list={got} dot="bg-emerald-500" />
    </div>
  );
};

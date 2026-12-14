import React, { useEffect, useState } from 'react';
import { errorText, saAnalysis, saApprovePlan, saDraftPlan, saSavePlan, saTests, type Analysis, type PlanContent, type PlanKind } from './api';
import { useTaskTimer } from './timer';

// Test analysis and group plans (Saudi pack PR 2): mastery per objective, missed skills, the five levels, and a plan per group
// (علاجية / تعزيزية / إثرائية) drafted by the AI, edited and approved by the teacher. The report prints (A4, right to left) with
// the school's logo and name: the browser's "Save as PDF".
const PLAN_ORDER: PlanKind[] = ['remedial', 'reinforcement', 'enrichment'];
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

const Bar: React.FC<{ value: number | null; warn?: boolean }> = ({ value, warn }) => (
  <span className="sa-bar" aria-hidden="true"><span className={`sa-bar-fill ${warn ? 'sa-bar-fill--warn' : ''}`} style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></span>
);

export const AnalysisList: React.FC<{ onOpen: (id: string) => void }> = ({ onOpen }) => {
  const [tests, setTests] = useState<Awaited<ReturnType<typeof saTests>>['tests'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saTests().then((r) => setTests(r.tests), (e) => setError(errorText(e))); }, []);
  return (
    <div data-testid="sa-analysis-list">
      <h1 className="sa-h1">تحليل نتائج الاختبارات</h1>
      {error && <div className="sa-card sa-error">{error}</div>}
      {!tests ? <div className="sa-muted">جارٍ التحميل…</div> : !tests.length ? <div className="sa-card sa-muted">لا توجد اختبارات بنتائج معلنة في فصولك بعد.</div> : (
        <div className="sa-card">
          <table className="sa-table">
            <thead><tr><th>الاختبار</th><th>المادة</th><th>الفصول</th><th>النتائج</th><th></th></tr></thead>
            <tbody>
              {tests.map((t) => (
                <tr key={t.id}>
                  <td>{t.title}</td><td>{t.subject}</td><td>{t.classes.map((c) => c.name).join('، ')}</td><td>{t.results}</td>
                  <td><button className="sa-btn sa-btn--ghost" onClick={() => onOpen(t.id)} data-testid={`sa-open-${t.id}`}>عرض التحليل</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const PlanEditor: React.FC<{ content: PlanContent; onSave: (c: PlanContent) => void; busy: boolean }> = ({ content, onSave, busy }) => {
  const [c, setC] = useState(content);
  useEffect(() => setC(content), [content]);
  return (
    <div className="sa-plan-edit sa-no-print">
      <label className="sa-field">العنوان<input value={c.title} onChange={(e) => setC({ ...c, title: e.target.value })} /></label>
      <label className="sa-field">الأهداف (سطر لكل هدف)<textarea rows={3} value={c.goals.join('\n')} onChange={(e) => setC({ ...c, goals: lines(e.target.value) })} data-testid="sa-plan-goals" /></label>
      {c.activities.map((a, i) => (
        <div className="sa-grid" key={i}>
          <label className="sa-field">النشاط {i + 1}<input value={a.title} onChange={(e) => setC({ ...c, activities: c.activities.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} /></label>
          <label className="sa-field">الوصف<input value={a.description} onChange={(e) => setC({ ...c, activities: c.activities.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} /></label>
          <label className="sa-field">المدة<input value={a.duration} onChange={(e) => setC({ ...c, activities: c.activities.map((x, j) => (j === i ? { ...x, duration: e.target.value } : x)) })} /></label>
        </div>
      ))}
      <label className="sa-field">الاستراتيجيات (سطر لكل استراتيجية)<textarea rows={2} value={c.strategies.join('\n')} onChange={(e) => setC({ ...c, strategies: lines(e.target.value) })} /></label>
      <label className="sa-field">المصادر (سطر لكل مصدر)<textarea rows={2} value={c.resources.join('\n')} onChange={(e) => setC({ ...c, resources: lines(e.target.value) })} /></label>
      <label className="sa-field">المتابعة والتقويم<textarea rows={2} value={c.followUp} onChange={(e) => setC({ ...c, followUp: e.target.value })} /></label>
      <label className="sa-field">المدة الزمنية<input value={c.timeline} onChange={(e) => setC({ ...c, timeline: e.target.value })} /></label>
      <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => onSave(c)} data-testid="sa-plan-save">حفظ التعديلات</button>
    </div>
  );
};

const PlanView: React.FC<{ c: PlanContent }> = ({ c }) => (
  <div className="sa-plan-view" data-tour="sa-plan-view">
    <h4 className="sa-h3">{c.title}</h4>
    <strong>الأهداف</strong><ul>{c.goals.map((g, i) => <li key={i}>{g}</li>)}</ul>
    <strong>الأنشطة</strong>
    <table className="sa-table"><thead><tr><th>النشاط</th><th>الوصف</th><th>المدة</th></tr></thead><tbody>{c.activities.map((a, i) => <tr key={i}><td>{a.title}</td><td>{a.description}</td><td>{a.duration}</td></tr>)}</tbody></table>
    {!!c.strategies.length && <p><strong>الاستراتيجيات: </strong>{c.strategies.join('، ')}</p>}
    {!!c.resources.length && <p><strong>المصادر: </strong>{c.resources.join('، ')}</p>}
    {c.followUp && <p><strong>المتابعة والتقويم: </strong>{c.followUp}</p>}
    {c.timeline && <p><strong>المدة الزمنية: </strong>{c.timeline}</p>}
  </div>
);

export const AnalysisReport: React.FC<{ id: string; onBack: () => void }> = ({ id, onBack }) => {
  const [classId, setClassId] = useState('all');
  const [a, setA] = useState<Analysis | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<PlanKind | null>(null);
  // Shown when a draft came from the template because the school's daily AI limit (or the test-spend cap) was reached.
  const [notice, setNotice] = useState<string | null>(null);
  const draft = (kind: PlanKind) => act(kind, async () => { setNotice(null); const r = await saDraftPlan(id, classId, kind); if (r.notice) setNotice(r.notice); });
  const finishAnalysis = useTaskTimer('test_analysis', id);
  const finishPlan = useTaskTimer('group_plan', id);
  const load = () => saAnalysis(id, classId).then((r) => { setA(r); setError(null); }, (e) => setError(errorText(e)));
  useEffect(() => { void load(); }, [id, classId]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (kind: PlanKind, f: () => Promise<unknown>) => { setBusy(kind); setError(null); try { await f(); await load(); } catch (e) { setError(errorText(e)); } finally { setBusy(null); } };
  if (!a) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  const date = new Date().toLocaleDateString('ar-SA-u-ca-islamic-umalqura', { year: 'numeric', month: 'long', day: 'numeric' });

  return (
    <div className="sa-report" data-testid="sa-report">
      <div className="sa-row sa-no-print">
        <button className="sa-link" onClick={onBack}>→ كل الاختبارات</button>
        <label className="sa-field sa-inline">الفصل
          <select value={classId} onChange={(e) => setClassId(e.target.value)} data-testid="sa-report-class">
            <option value="all">كل الفصول</option>
            {a.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <button className="sa-btn" onClick={() => { void finishAnalysis(); window.print(); }} data-testid="sa-print">طباعة / حفظ PDF</button>
      </div>

      <header className="sa-print-head" data-testid="sa-print-head">
        {a.school.logoDataUrl ? <img className="sa-logo sa-logo--big" src={a.school.logoDataUrl} alt="شعار المدرسة" /> : <span className="sa-logo sa-logo--mark sa-logo--big" aria-hidden="true">{a.school.name.trim()[0]}</span>}
        <div>
          <div className="sa-school-name">{a.school.name}</div>
          <h1 className="sa-h1" data-testid="sa-report-title">تقرير تحليل نتائج: {a.test.title}</h1>
          <div className="sa-muted">المادة: {a.test.subject} · {classId === 'all' ? a.classes.map((c) => c.name).join('، ') : a.classes.find((c) => c.id === classId)?.name} · {date}</div>
        </div>
      </header>

      <section className="sa-card sa-summary">
        <div className="sa-kpi"><span>عدد الطلاب</span><strong data-testid="sa-kpi-students">{a.summary.students}</strong></div>
        <div className="sa-kpi"><span>المتوسط</span><strong>{a.summary.average ?? '—'}٪</strong></div>
        <div className="sa-kpi"><span>نسبة النجاح (≥ {a.summary.passMark})</span><strong>{a.summary.passPct}٪</strong></div>
        <div className="sa-kpi"><span>عدد الأسئلة</span><strong>{a.test.questions}</strong></div>
      </section>

      <section className="sa-card" data-testid="sa-levels-table">
        <h2 className="sa-h2">تصنيف الطلاب حسب المستوى</h2>
        <p className="sa-source"><span className="sa-badge">قابلة للتعديل من المدرسة</span><span className="sa-badge sa-badge--warn">رسمي جزئياً</span>{a.levelsNote}</p>
        <table className="sa-table">
          <thead><tr><th>المستوى</th><th>الحد الأدنى</th><th>العدد</th><th>النسبة</th><th></th></tr></thead>
          <tbody>{a.levels.map((l) => <tr key={l.key} data-testid={`sa-level-row-${l.key}`}><td>{l.label}</td><td>{l.min}٪</td><td>{l.count}</td><td>{l.pct}٪</td><td><Bar value={l.pct} /></td></tr>)}</tbody>
        </table>
      </section>

      <section className="sa-card" data-testid="sa-objectives">
        <h2 className="sa-h2">نسبة الإتقان لكل هدف</h2>
        <table className="sa-table">
          <thead><tr><th>الهدف</th><th>الأسئلة</th><th>نسبة الإتقان</th><th>المتقنون (≥ {a.summary.masteredMin}٪)</th><th></th></tr></thead>
          <tbody>{a.objectives.map((o) => <tr key={o.id}><td>{o.title}</td><td>{o.questions}</td><td>{o.mastery}٪</td><td>{o.masteredStudents} ({o.masteredPct}٪)</td><td><Bar value={o.mastery} warn={o.mastery < a.summary.masteredMin} /></td></tr>)}</tbody>
        </table>
      </section>

      <section className="sa-card" data-testid="sa-missed">
        <h2 className="sa-h2">المهارات المفقودة</h2>
        {!a.missedSkills.length ? <p className="sa-muted">أتقن الطلاب الأهداف كلها.</p> : <ul>{a.missedSkills.map((m) => <li key={m.objectiveId}>{m.title}: {m.mastery}٪</li>)}</ul>}
        <h3 className="sa-h3">مستويات بلوم</h3>
        <table className="sa-table"><thead><tr><th>المستوى</th><th>الأسئلة</th><th>نسبة الإجابة الصحيحة</th></tr></thead>
          <tbody>{a.bloom.filter((b) => b.questions).map((b) => <tr key={b.level}><td>{b.label}</td><td>{b.questions}</td><td>{b.correctPct}٪</td></tr>)}</tbody></table>
      </section>

      {notice && <p className="sa-error sa-no-print" role="status" data-testid="sa-ai-notice">{notice}</p>}

      {PLAN_ORDER.map((kind) => {
        const g = a.groups.find((x) => x.kind === kind)!;
        return (
          <section className="sa-card sa-group" key={kind} data-testid={`sa-group-${kind}`}>
            <h2 className="sa-h2">{g.label} · {g.levels.join(' و')} · {g.count} طالباً ({g.pct}٪)</h2>
            {!g.count ? <p className="sa-muted">لا يوجد طلاب في هذه المجموعة.</p> : (
              <>
                <p className="sa-muted">الطلاب: {g.students.map((s) => `${s.name} (${s.score}٪)`).join('، ')}</p>
                {!!g.missed.length && <p><strong>مهارات المجموعة دون الإتقان: </strong>{g.missed.map((m) => `${m.title} (${m.mastery}٪)`).join('، ')}</p>}
                {g.plan ? (
                  <>
                    <p>
                      <span className={`sa-badge ${g.plan.status === 'approved' ? '' : 'sa-badge--warn'}`} data-testid={`sa-plan-status-${kind}`}>{g.plan.status === 'approved' ? 'خطة معتمدة' : 'مسودة'}</span>
                      <span className="sa-muted sa-no-print">{g.plan.draftedBy === 'ai' ? 'صاغها الذكاء الاصطناعي، ويراجعها المعلم' : 'مسودة من قالب جاهز، ويراجعها المعلم'}</span>
                      {g.plan.status === 'approved' && g.plan.errorsWritten !== null && kind !== 'enrichment' && <span className="sa-muted sa-no-print"> · أُضيفت {g.plan.errorsWritten} مهارة إلى «أخطاء للعمل عليها» لدى الطلاب</span>}
                    </p>
                    <PlanView c={g.plan.content} />
                    {g.plan.status === 'draft' && (
                      <>
                        <PlanEditor content={g.plan.content} busy={busy === kind} onSave={(c) => act(kind, () => saSavePlan(g.plan!.id, c))} />
                        <div className="sa-row sa-no-print">
                          <button className="sa-btn" disabled={busy === kind} onClick={() => act(kind, async () => { await saApprovePlan(g.plan!.id); void finishPlan(); void finishAnalysis(); })} data-testid={`sa-plan-approve-${kind}`}>اعتماد الخطة</button>
                          <button className="sa-btn sa-btn--ghost" disabled={busy === kind} onClick={() => draft(kind)}>إعادة الصياغة</button>
                        </div>
                      </>
                    )}
                  </>
                ) : (
                  <button className="sa-btn sa-no-print" disabled={busy === kind} onClick={() => draft(kind)} data-testid={`sa-plan-draft-${kind}`}>{busy === kind ? 'جارٍ الصياغة…' : `صياغة مسودة ${g.label}`}</button>
                )}
              </>
            )}
          </section>
        );
      })}
      {error && <div className="sa-card sa-error" role="alert">{error}</div>}
      <footer className="sa-print-foot">أُعدّ هذا التقرير في منصة إنارة. توقيع المعلم: ____________ · توقيع قائد المدرسة: ____________</footer>
    </div>
  );
};

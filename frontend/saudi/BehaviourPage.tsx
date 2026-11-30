import React, { useEffect, useState } from 'react';
import { errorText, saAddNote, saBehaviourCatalog, saBehaviourReport, saBehaviourStudents, saDeleteNote, saStudentBehaviour, type BehaviourCatalog, type BehaviourReport } from './api';

// Behaviour notes (Saudi pack PR 6): a teacher notes a learner of their classes from a fixed list (positive / needs follow-up); an
// optional short comment, never about health or family. The periodic report (academic + behaviour) is for the principal and the
// student counsellors; a teacher sees their own classes. The behaviour mark (إيجابي 80 + متميز 20 by default) is editable and
// labelled as from a secondary source.
export const BehaviourPage: React.FC<{ school: { name: string; logoDataUrl: string | null } }> = ({ school }) => {
  const [tab, setTab] = useState<'note' | 'report'>('note');
  const [cat, setCat] = useState<BehaviourCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saBehaviourCatalog().then((c) => { setCat(c); if (c.wholeSchool && !c.canWrite) setTab('report'); }, (e) => setError(errorText(e))); }, []);
  if (!cat) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  return (
    <div data-testid="sa-behaviour">
      <div className="sa-row sa-no-print">
        <h1 className="sa-h1">السلوك والمواظبة</h1>
        {cat.canWrite && <button className={`sa-tab ${tab === 'note' ? 'sa-tab--on' : ''}`} onClick={() => setTab('note')} data-testid="sa-beh-tab-note">تسجيل ملاحظة</button>}
        <button className={`sa-tab ${tab === 'report' ? 'sa-tab--on' : ''}`} onClick={() => setTab('report')} data-testid="sa-beh-tab-report">التقرير الدوري</button>
      </div>
      {tab === 'note' ? <NotePanel cat={cat} /> : <ReportPanel cat={cat} school={school} />}
    </div>
  );
};

const NotePanel: React.FC<{ cat: BehaviourCatalog }> = ({ cat }) => {
  const [students, setStudents] = useState<{ id: string; name: string; className: string }[]>([]);
  const [cls, setCls] = useState('');
  const [sid, setSid] = useState('');
  const [comment, setComment] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [hist, setHist] = useState<Awaited<ReturnType<typeof saStudentBehaviour>> | null>(null);
  useEffect(() => { saBehaviourStudents().then((r) => { setStudents(r.students); setCls(r.students[0]?.className ?? ''); }, () => setStudents([])); }, []);
  useEffect(() => { if (sid) saStudentBehaviour(sid).then(setHist, () => setHist(null)); else setHist(null); }, [sid]);
  const classes = [...new Set(students.map((s) => s.className))];
  const add = async (type: string) => {
    setMsg(null);
    try { const n = await saAddNote({ studentId: sid, type, comment }); setMsg({ ok: true, text: `سُجّلت: ${n.label}` }); setComment(''); setHist(await saStudentBehaviour(sid)); } catch (e) { setMsg({ ok: false, text: errorText(e) }); }
  };
  const del = async (id: string) => { try { await saDeleteNote(id); setHist(await saStudentBehaviour(sid)); } catch (e) { setMsg({ ok: false, text: errorText(e) }); } };
  return (
    <section className="sa-card">
      <div className="sa-grid">
        <label className="sa-field">الفصل<select value={cls} onChange={(e) => { setCls(e.target.value); setSid(''); }}>{classes.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        <label className="sa-field">الطالب<select value={sid} onChange={(e) => setSid(e.target.value)} data-testid="sa-beh-student"><option value="">— اختر —</option>{students.filter((s) => s.className === cls).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      </div>
      <label className="sa-field">تعليق قصير (اختياري، 140 حرفاً)<input maxLength={140} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="بلا معلومات صحية أو أسرية" data-testid="sa-beh-comment" /></label>
      <p className="sa-muted">لا يُكتب هنا شيء عن الصحة أو الأسرة أو الظروف الشخصية.</p>
      {(['positive', 'followUp'] as const).map((k) => (
        <div key={k}>
          <h3 className="sa-h3">{k === 'positive' ? 'ملاحظة إيجابية' : 'تحتاج متابعة'}</h3>
          <div className="sa-row">{cat.types.filter((t) => t.kind === k).map((t) => <button key={t.key} className={`sa-chip ${k === 'positive' ? 'sa-chip--pos' : 'sa-chip--fol'}`} disabled={!sid} onClick={() => add(t.key)} data-testid={`sa-beh-${t.key}`}>{t.label}</button>)}</div>
        </div>
      ))}
      {msg && <p className={msg.ok ? 'sa-ok sa-card' : 'sa-error'} role="status" data-testid="sa-beh-msg">{msg.text}</p>}
      {hist && (
        <div data-testid="sa-beh-history">
          <h3 className="sa-h3">ملاحظات آخر 30 يوماً · درجة السلوك: {hist.mark.mark} من {hist.mark.max}</h3>
          <table className="sa-table"><thead><tr><th>التاريخ</th><th>الملاحظة</th><th>التعليق</th><th>المعلم</th><th></th></tr></thead>
            <tbody>{hist.notes.map((n) => <tr key={n.id}><td>{n.date}</td><td>{n.kind === 'positive' ? '✔ ' : '• '}{n.label}</td><td>{n.comment ?? ''}</td><td>{n.teacher}</td><td>{n.mine && <button className="sa-link" onClick={() => del(n.id)}>حذف</button>}</td></tr>)}</tbody></table>
        </div>
      )}
    </section>
  );
};

const ReportPanel: React.FC<{ cat: BehaviourCatalog; school: { name: string; logoDataUrl: string | null } }> = ({ cat, school }) => {
  const [r, setR] = useState<BehaviourReport | null>(null);
  const [q, setQ] = useState<{ from?: string; to?: string; classId?: string }>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saBehaviourReport(q).then(setR, (e) => setError(errorText(e))); }, [q]);
  if (!r) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  return (
    <div data-testid="sa-beh-report">
      <div className="sa-row sa-no-print">
        <label className="sa-field sa-inline">من<input type="date" value={r.period.from} onChange={(e) => setQ({ ...q, from: e.target.value })} /></label>
        <label className="sa-field sa-inline">إلى<input type="date" value={r.period.to} onChange={(e) => setQ({ ...q, to: e.target.value })} /></label>
        <label className="sa-field sa-inline">الفصل<select value={q.classId ?? ''} onChange={(e) => setQ({ ...q, classId: e.target.value || undefined })}><option value="">الكل</option>{r.classes.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()} data-testid="sa-beh-print">طباعة / حفظ PDF</button>
      </div>
      <header className="sa-print-head">
        {school.logoDataUrl ? <img className="sa-logo sa-logo--big" src={school.logoDataUrl} alt="شعار المدرسة" /> : <span className="sa-logo sa-logo--mark sa-logo--big" aria-hidden="true">{school.name.trim()[0]}</span>}
        <div><div className="sa-school-name">{school.name}</div><h2 className="sa-h1">التقرير الدوري: المستوى الدراسي والسلوك</h2><div className="sa-muted">من {r.period.from} إلى {r.period.to}{r.wholeSchool ? ' · لقائد المدرسة والموجّه الطلابي' : ' · فصولي'}</div></div>
      </header>
      <p className="sa-source"><span className="sa-badge">قابلة للتعديل من المدرسة</span><span className="sa-badge sa-badge--warn">غير موثّق رسمياً</span>{cat.note} الدرجة = {r.settings.baseLabel} ({r.settings.baseMax}) + {r.settings.distinguishedLabel} ({r.settings.distinguishedMax}).</p>
      <table className="sa-table" data-testid="sa-beh-table">
        <thead><tr><th>الطالب</th><th>الفصل</th><th>الاختبارات</th><th>المتوسط</th><th>المستوى</th><th>إيجابية</th><th>تحتاج متابعة</th><th>درجة السلوك</th></tr></thead>
        <tbody>{r.rows.map((x) => <tr key={x.id}><td>{x.name}</td><td>{x.className}</td><td>{x.academic.tests}</td><td>{x.academic.average ?? '—'}</td><td>{x.academic.level ?? '—'}</td><td>{x.behaviour.positive}</td><td>{x.behaviour.followUp}</td><td>{x.behaviour.mark} / {x.behaviour.max}</td></tr>)}</tbody>
      </table>
      <footer className="sa-print-foot">توقيع الموجّه الطلابي: ____________ · توقيع قائد المدرسة: ____________</footer>
    </div>
  );
};

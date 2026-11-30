import React, { useEffect, useState } from 'react';
import { errorText, saCreateLesson, saLesson, saLessonOptions, saLessons, saSaveLesson, saUpdateLesson, type LessonView } from './api';
import { useTaskTimer } from './timer';

// Lesson plans on the school's template (تحضير الدروس). The fields are the commonly used ones, renamed / added / hidden by the school
// in its settings; this is not an official form, and the page says so. A plan can take its objectives from a table of
// specifications. The plan prints (A4, right to left) with the school's name.
type Options = Awaited<ReturnType<typeof saLessonOptions>>;

export const LessonList: React.FC<{ onOpen: (id: string) => void; onNew: () => void }> = ({ onOpen, onNew }) => {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof saLessons>>['lessons'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saLessons().then((r) => setRows(r.lessons), (e) => setError(errorText(e))); }, []);
  return (
    <div data-testid="sa-lesson-list">
      <div className="sa-row"><h1 className="sa-h1">تحضير الدروس</h1><button className="sa-btn" onClick={onNew} data-testid="sa-lesson-new">تحضير درس جديد</button></div>
      {error && <div className="sa-card sa-error">{error}</div>}
      {rows && !rows.length && <div className="sa-card sa-muted">لا توجد دروس محضّرة بعد.</div>}
      {!!rows?.length && (
        <div className="sa-card">
          <table className="sa-table">
            <thead><tr><th>الدرس</th><th>الحالة</th><th>آخر تعديل</th><th></th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.id}><td>{r.title}</td><td>{r.status === 'saved' ? `محفوظ (نسخة ${r.version})` : 'مسودة'}</td><td>{new Date(r.updatedAt).toLocaleDateString('ar-SA-u-ca-gregory')}</td><td><button className="sa-btn sa-btn--ghost" onClick={() => onOpen(r.id)}>فتح</button></td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const NewLesson: React.FC<{ options: Options; onCreated: (id: string) => void }> = ({ options, onCreated }) => {
  const first = options.subjects[0];
  const [f, setF] = useState({ curriculumId: first?.curriculumId ?? '', title: '', lessonId: '', specId: '', className: '', durationMinutes: 45 });
  const [error, setError] = useState<string | null>(null);
  const subject = options.subjects.find((s) => s.curriculumId === f.curriculumId);
  if (!first) return <div className="sa-card sa-muted">لا توجد مواد تدرّسها.</div>;
  const create = async () => {
    setError(null);
    try { const p = await saCreateLesson({ curriculumId: f.curriculumId, title: f.title, ...(f.lessonId ? { lessonId: f.lessonId } : {}), ...(f.specId ? { specId: f.specId } : {}), className: f.className, durationMinutes: f.durationMinutes }); onCreated(p.id); } catch (e) { setError(errorText(e)); }
  };
  return (
    <section className="sa-card" data-testid="sa-lesson-create">
      <h1 className="sa-h1">تحضير درس جديد</h1>
      <p className="sa-source"><span className="sa-badge sa-badge--warn">ليس نموذجاً رسمياً</span>{options.note}</p>
      <div className="sa-grid">
        <label className="sa-field">المادة<select value={f.curriculumId} onChange={(e) => setF({ ...f, curriculumId: e.target.value, lessonId: '', specId: '' })}>{options.subjects.map((s) => <option key={s.curriculumId} value={s.curriculumId}>{s.name}</option>)}</select></label>
        <label className="sa-field">الدرس في المقرر<select value={f.lessonId} onChange={(e) => setF({ ...f, lessonId: e.target.value, title: f.title || subject?.lessons.find((l) => l.id === e.target.value)?.title || '' })} data-testid="sa-lesson-pick"><option value="">—</option>{subject?.lessons.map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}</select></label>
        <label className="sa-field">عنوان الدرس<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} data-testid="sa-lesson-title" /></label>
        <label className="sa-field">الأهداف من جدول مواصفات<select value={f.specId} onChange={(e) => setF({ ...f, specId: e.target.value })} data-testid="sa-lesson-spec"><option value="">— أهداف الدرس من المقرر —</option>{subject?.specs.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
        <label className="sa-field">الفصل<input value={f.className} onChange={(e) => setF({ ...f, className: e.target.value })} /></label>
        <label className="sa-field">زمن الحصة (دقيقة)<input type="number" min={10} max={240} value={f.durationMinutes} onChange={(e) => setF({ ...f, durationMinutes: Number(e.target.value) })} /></label>
      </div>
      {error && <p className="sa-error">{error}</p>}
      <button className="sa-btn" onClick={create} data-testid="sa-lesson-create-btn">إنشاء التحضير</button>
    </section>
  );
};

export const LessonEditor: React.FC<{ id?: string; school: { name: string; logoDataUrl: string | null }; onSaved: (id: string) => void; onBack: () => void }> = ({ id, school, onSaved, onBack }) => {
  const [options, setOptions] = useState<Options | null>(null);
  const [d, setD] = useState<Awaited<ReturnType<typeof saLesson>> | null>(null);
  const [lesson, setLesson] = useState<LessonView | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const finishTime = useTaskTimer('lesson_plan', id);
  useEffect(() => {
    if (id) saLesson(id).then((r) => { setD(r); setLesson(r.lesson); }, (e) => setMsg({ ok: false, text: errorText(e) }));
    else saLessonOptions().then(setOptions, (e) => setMsg({ ok: false, text: errorText(e) }));
  }, [id]);
  if (!id) return (
    <div>
      <button className="sa-link sa-no-print" onClick={onBack}>→ كل الدروس</button>
      {options ? <NewLesson options={options} onCreated={onSaved} /> : msg ? <div className="sa-card sa-error">{msg.text}</div> : <div className="sa-muted">جارٍ التحميل…</div>}
    </div>
  );
  if (!d || !lesson) return msg ? <div className="sa-card sa-error">{msg.text}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  const setSection = (key: string, content: string) => setLesson({ ...lesson, sections: lesson.sections.map((s) => (s.key === key ? { ...s, content } : s)) });
  const persist = async (andSave: boolean) => {
    setBusy(true); setMsg(null);
    try {
      let v = await saUpdateLesson(lesson.id, { title: lesson.title, className: lesson.learnerLevel, durationMinutes: lesson.durationMinutes, sections: lesson.sections.map((s) => ({ key: s.key, content: s.content })) });
      if (andSave) { v = await saSaveLesson(lesson.id); void finishTime(); }
      setLesson(v); setMsg({ ok: true, text: andSave ? `حُفظ التحضير (النسخة ${v.version}).` : 'حُفظت التعديلات.' });
    } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };

  return (
    <div data-testid="sa-lesson-editor">
      <div className="sa-row sa-no-print">
        <button className="sa-link" onClick={onBack}>→ كل الدروس</button>
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()} data-testid="sa-lesson-print">طباعة / حفظ PDF</button>
      </div>
      <header className="sa-print-head">
        {school.logoDataUrl ? <img className="sa-logo sa-logo--big" src={school.logoDataUrl} alt="شعار المدرسة" /> : <span className="sa-logo sa-logo--mark sa-logo--big" aria-hidden="true">{school.name.trim()[0]}</span>}
        <div>
          <div className="sa-school-name">{school.name}</div>
          <h1 className="sa-h1">تحضير درس: {lesson.title}</h1>
          <div className="sa-muted">المادة: {d.subject}{d.lessonTitle ? ` · الدرس: ${d.lessonTitle}` : ''}{lesson.learnerLevel ? ` · الفصل: ${lesson.learnerLevel}` : ''} · الزمن: {lesson.durationMinutes} دقيقة</div>
        </div>
      </header>
      <p className="sa-source sa-no-print"><span className="sa-badge sa-badge--warn">ليس نموذجاً رسمياً</span>{d.note}</p>
      {lesson.specId && <p className="sa-muted" data-testid="sa-lesson-spec-link">الأهداف مرتبطة بجدول المواصفات: {d.objectives.map((o) => o.title).join('، ')}</p>}
      <section className="sa-card sa-no-print">
        <div className="sa-grid">
          <label className="sa-field">عنوان الدرس<input value={lesson.title} onChange={(e) => setLesson({ ...lesson, title: e.target.value })} /></label>
          <label className="sa-field">الفصل<input value={lesson.learnerLevel} onChange={(e) => setLesson({ ...lesson, learnerLevel: e.target.value })} /></label>
          <label className="sa-field">الزمن (دقيقة)<input type="number" value={lesson.durationMinutes} onChange={(e) => setLesson({ ...lesson, durationMinutes: Number(e.target.value) })} /></label>
        </div>
      </section>
      <table className="sa-table sa-lesson-table" data-testid="sa-lesson-fields">
        <tbody>
          {lesson.sections.map((s) => (
            <tr key={s.key}>
              <th className="sa-lesson-label">{s.label}</th>
              <td>
                <textarea className="sa-no-print" rows={Math.max(2, Math.min(8, s.content.split('\n').length + 1))} value={s.content} onChange={(e) => setSection(s.key, e.target.value)} data-testid={`sa-lesson-input-${s.key}`} />
                <div className="sa-print-only sa-pre">{s.content}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {msg && <div className={`sa-card ${msg.ok ? 'sa-ok' : 'sa-error'}`} role="status" data-testid="sa-lesson-msg">{msg.text}</div>}
      <div className="sa-row sa-no-print sa-sticky">
        <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => persist(false)}>حفظ التعديلات</button>
        <button className="sa-btn" disabled={busy} onClick={() => persist(true)} data-testid="sa-lesson-save">حفظ التحضير</button>
      </div>
      <footer className="sa-print-foot">توقيع المعلم: ____________ · توقيع المشرف / قائد المدرسة: ____________</footer>
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { errorText, saBook, saBooks, saConfirmBook, saDraftToc, saSaveBook, type Book, type BookList, type BookUnit } from './api';

// The school's textbook structure (Saudi pack PR 11): grade -> semester -> subject -> unit -> lesson -> pages, entered by the school
// from its own books (a table of contents pasted or uploaded as a text / CSV file, or by hand). The AI may draft it from the table
// of contents; the teacher reviews it, links each lesson to an ENARA lesson, saves and confirms. Titles and page numbers only.
const GRADES = ['الأول الابتدائي', 'الثاني الابتدائي', 'الثالث الابتدائي', 'الرابع الابتدائي', 'الخامس الابتدائي', 'السادس الابتدائي', 'الأول المتوسط', 'الثاني المتوسط', 'الثالث المتوسط', 'الأول الثانوي', 'الثاني الثانوي', 'الثالث الثانوي'];
const SEMESTERS = ['الأول', 'الثاني', 'الثالث'];
const SOURCE: Record<string, string> = { manual: 'إدخال يدوي', toc_ai: 'من الفهرس بالذكاء الاصطناعي', toc_parsed: 'من الفهرس', table: 'من جدول', seed: 'بيانات العرض' };
const num = (v: string) => { const n = Number(v); return v.trim() && Number.isInteger(n) && n > 0 ? n : undefined; };

export const CurriculumPage: React.FC<{ canWrite: boolean }> = ({ canWrite }) => {
  const [list, setList] = useState<BookList | null>(null);
  const [open, setOpen] = useState<Book | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => saBooks().then(setList, (e) => setError(errorText(e)));
  useEffect(() => { void load(); }, []);
  if (!list) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  if (open) return <BookEditor list={list} book={open === 'new' ? null : open} canWrite={canWrite} onBack={() => { setOpen(null); void load(); }} />;
  return (
    <div data-testid="sa-curriculum">
      <div className="sa-row"><h1 className="sa-h1">بنية المنهج</h1>{canWrite && <button className="sa-btn" onClick={() => setOpen('new')} data-testid="sa-book-new">كتاب جديد</button>}</div>
      <p className="sa-muted">{list.contentNote}</p>
      <p className="sa-muted" data-testid="sa-code-note">{list.codeNote}</p>
      {!list.books.length ? <div className="sa-card">لم تُدخل المدرسة بنية أي كتاب بعد.</div> : (
        <table className="sa-table">
          <thead><tr><th>الصف</th><th>الفصل الدراسي</th><th>المادة</th><th>الوحدات</th><th>الدروس</th><th>الحالة</th><th>المصدر</th><th /></tr></thead>
          <tbody>{list.books.map((b) => (
            <tr key={b.id} data-testid="sa-book-row">
              <td>{GRADES[b.grade - 1]}</td><td>{SEMESTERS[b.semester - 1]}</td><td>{b.subjectName}</td><td>{b.unitCount}</td><td>{b.lessons}</td>
              <td><span className={`sa-badge ${b.status === 'confirmed' ? '' : 'sa-badge--warn'}`}>{b.status === 'confirmed' ? 'معتمد' : 'مسودة'}</span></td>
              <td className="sa-muted">{SOURCE[b.source] ?? b.source}</td>
              <td><button className="sa-link" onClick={() => saBook(b.id).then(setOpen, (e) => setError(errorText(e)))} data-testid="sa-book-open">فتح</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {error && <p className="sa-error">{error}</p>}
    </div>
  );
};

const BookEditor: React.FC<{ list: BookList; book: Book | null; canWrite: boolean; onBack: () => void }> = ({ list, book, canWrite, onBack }) => {
  const [grade, setGrade] = useState(book?.grade ?? 7);
  const [semester, setSemester] = useState(book?.semester ?? 1);
  const [subjectName, setSubjectName] = useState(book?.subjectName ?? '');
  const [edition, setEdition] = useState(book?.edition ?? '');
  const [curriculumId, setCurriculumId] = useState(book?.curriculumId ?? '');
  const [units, setUnits] = useState<BookUnit[]>(book?.units ?? []);
  const [source, setSource] = useState(book?.source ?? 'manual');
  const [saved, setSaved] = useState<Book | null>(book);
  const [toc, setToc] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const lessons = list.curricula.find((c) => c.id === curriculumId)?.lessons ?? [];
  const dirty = () => setSaved((s) => (s ? { ...s, status: 'draft' } : s));
  const setUnit = (ui: number, u: Partial<BookUnit>) => { setUnits(units.map((x, i) => (i === ui ? { ...x, ...u } : x))); dirty(); };
  const setLesson = (ui: number, li: number, l: Partial<BookUnit['lessons'][number]>) => setUnit(ui, { lessons: units[ui].lessons.map((x, i) => (i === li ? { ...x, ...l } : x)) });
  const run = async (f: () => Promise<void>) => { setBusy(true); setMsg(null); try { await f(); } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); } };
  const draft = (useAi: boolean) => run(async () => {
    const r = await saDraftToc(toc, useAi);
    setUnits(r.units); setSource(r.draftedBy === 'ai' ? 'toc_ai' : /[,;\t]/.test(toc) ? 'table' : 'toc_parsed'); dirty();
    setMsg({ ok: !r.notice, text: r.notice ?? (r.draftedBy === 'ai' ? 'صاغ الذكاء الاصطناعي البنية من الفهرس. راجعها ثم احفظها.' : 'استُخرجت البنية من الفهرس. راجعها ثم احفظها.') });
  });
  const save = () => run(async () => {
    const b = await saSaveBook({ id: saved?.id, grade, semester, subjectName, edition, curriculumId: curriculumId || undefined, source, units });
    setSaved(b); setUnits(b.units); setMsg({ ok: true, text: 'حُفظت المسودة. اعتمدها بعد مراجعتها.' });
  });
  const confirm = () => run(async () => {
    const b = await saConfirmBook(saved!.id);
    setSaved(b); setMsg({ ok: true, text: `اعتُمد الكتاب. يذكر المعلم الذكي الوحدة والدرس والصفحات للدروس المربوطة${b.objectivesTagged ? `، وأُضيف رمز الدرس إلى ${b.objectivesTagged} من أهداف التعلم` : ''}.` });
  });
  const onFile = (f: File | undefined) => { if (f) void f.text().then((t) => setToc(t.slice(0, 8000))); };

  return (
    <div data-testid="sa-book-editor">
      <div className="sa-row"><button className="sa-link" onClick={onBack}>→ كل الكتب</button><h1 className="sa-h1">{subjectName || 'كتاب جديد'}</h1>
        {saved && <span className={`sa-badge ${saved.status === 'confirmed' ? '' : 'sa-badge--warn'}`} data-testid="sa-book-status">{saved.status === 'confirmed' ? 'معتمد' : 'مسودة'}</span>}</div>
      <p className="sa-muted">{list.codeNote}</p>
      <section className="sa-card">
        <div className="sa-grid">
          <label className="sa-field">الصف<select className="sa-input" value={grade} disabled={!canWrite} onChange={(e) => setGrade(Number(e.target.value))}>{GRADES.map((g, i) => <option key={g} value={i + 1}>{g}</option>)}</select></label>
          <label className="sa-field">الفصل الدراسي<select className="sa-input" value={semester} disabled={!canWrite} onChange={(e) => setSemester(Number(e.target.value))}>{SEMESTERS.map((s, i) => <option key={s} value={i + 1}>{s}</option>)}</select></label>
          <label className="sa-field">المادة<input className="sa-input" value={subjectName} disabled={!canWrite} onChange={(e) => setSubjectName(e.target.value)} placeholder="مثل: الرياضيات" data-testid="sa-book-subject" /></label>
          <label className="sa-field">الطبعة<input className="sa-input" value={edition} disabled={!canWrite} onChange={(e) => setEdition(e.target.value)} placeholder="مثل: طبعة 1447هـ" /></label>
          <label className="sa-field">مادة ENARA المرتبطة<select className="sa-input" value={curriculumId} disabled={!canWrite} onChange={(e) => setCurriculumId(e.target.value)}><option value="">—</option>{list.curricula.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        </div>
      </section>
      {canWrite && (
        <section className="sa-card sa-no-print">
          <h2 className="sa-h2">من فهرس الكتاب</h2>
          <p className="sa-muted">الصق نص صفحة الفهرس (كل وحدة في سطر يبدأ بكلمة «الوحدة»، وكل درس في سطر ينتهي برقم صفحته)، أو ارفع ملفاً نصياً أو جدولاً CSV (الوحدة، الدرس، من صفحة، إلى صفحة). لا تُرفع صفحات الكتاب نفسها.</p>
          <textarea className="sa-input" rows={6} value={toc} onChange={(e) => setToc(e.target.value)} data-testid="sa-toc-text" />
          <div className="sa-row">
            <input type="file" accept=".txt,.csv,text/plain,text/csv" onChange={(e) => onFile(e.target.files?.[0])} />
            <button className="sa-btn" disabled={busy || !toc.trim()} onClick={() => draft(true)} data-testid="sa-toc-ai">صياغة بالذكاء الاصطناعي</button>
            <button className="sa-btn sa-btn--ghost" disabled={busy || !toc.trim()} onClick={() => draft(false)} data-testid="sa-toc-parse">استخراج دون ذكاء اصطناعي</button>
          </div>
        </section>
      )}
      {msg && <p className={msg.ok ? 'sa-muted' : 'sa-error'} role="status" data-testid="sa-book-msg">{msg.text}</p>}
      {units.map((u, ui) => (
        <section className="sa-card" key={ui} data-testid="sa-book-unit">
          <div className="sa-row">
            <strong>الوحدة {ui + 1}</strong>
            <input className="sa-input" value={u.title} disabled={!canWrite} onChange={(e) => setUnit(ui, { title: e.target.value })} aria-label="عنوان الوحدة" />
            {u.code && <code className="sa-muted" title="رمز ENARA (ليس رمزاً رسمياً)">{u.code}</code>}
            {canWrite && <button className="sa-link" onClick={() => { setUnits(units.filter((_, i) => i !== ui)); dirty(); }}>حذف الوحدة</button>}
          </div>
          <table className="sa-table">
            <thead><tr><th>الدرس</th><th>من صفحة</th><th>إلى صفحة</th><th>درس ENARA</th><th>الرمز</th><th /></tr></thead>
            <tbody>{u.lessons.map((l, li) => (
              <tr key={li}>
                <td><input className="sa-input" value={l.title} disabled={!canWrite} onChange={(e) => setLesson(ui, li, { title: e.target.value })} aria-label="عنوان الدرس" /></td>
                <td><input className="sa-input sa-input--num" inputMode="numeric" value={l.pageFrom ?? ''} disabled={!canWrite} onChange={(e) => setLesson(ui, li, { pageFrom: num(e.target.value) })} aria-label="من صفحة" /></td>
                <td><input className="sa-input sa-input--num" inputMode="numeric" value={l.pageTo ?? ''} disabled={!canWrite} onChange={(e) => setLesson(ui, li, { pageTo: num(e.target.value) })} aria-label="إلى صفحة" /></td>
                <td><select className="sa-input" value={l.lessonIds?.[0] ?? ''} disabled={!canWrite || !lessons.length} onChange={(e) => setLesson(ui, li, { lessonIds: e.target.value ? [e.target.value] : [] })} aria-label="درس ENARA">
                  <option value="">—</option>{lessons.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></td>
                <td><code className="sa-muted">{l.code ?? ''}</code></td>
                <td>{canWrite && <button className="sa-link" onClick={() => setUnit(ui, { lessons: u.lessons.filter((_, i) => i !== li) })}>حذف</button>}</td>
              </tr>
            ))}</tbody>
          </table>
          {canWrite && <button className="sa-link" onClick={() => setUnit(ui, { lessons: [...u.lessons, { title: '' }] })}>+ درس</button>}
        </section>
      ))}
      {canWrite && (
        <div className="sa-row sa-no-print">
          <button className="sa-btn sa-btn--ghost" onClick={() => { setUnits([...units, { title: '', lessons: [{ title: '' }] }]); dirty(); }}>+ وحدة</button>
          <button className="sa-btn" disabled={busy || !units.length || !subjectName.trim()} onClick={save} data-testid="sa-book-save">حفظ المسودة</button>
          {saved && saved.status === 'draft' && <button className="sa-btn" disabled={busy} onClick={confirm} data-testid="sa-book-confirm">اعتماد البنية</button>}
        </div>
      )}
    </div>
  );
};

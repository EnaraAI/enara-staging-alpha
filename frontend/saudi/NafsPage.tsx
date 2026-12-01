import React, { useEffect, useMemo, useState } from 'react';
import { errorText, saNafsGenerate, saNafsItems, saNafsOptions, saNafsPractice, saNafsReadiness, saNafsReview, saNafsSave, type NafsItem, type NafsOptions, type NafsReadiness } from './api';

// NAFS-style practice (Saudi pack PR 12): items on the NAFS framework (official domains, 2026), each tagged to a domain and a Bloom
// level, drafted by AI or written by a teacher, checked by free rules and approved by a teacher before any learner sees them; a
// practice test from approved items; the readiness report per student and class, by domain. Never presented as official items.
const LETTERS = ['أ', 'ب', 'ج', 'د'];
const LEVEL_CLASS: Record<string, string> = { ready: 'sa-badge--ok', near: 'sa-badge--warn', support: 'sa-badge--bad' };

export const NafsPage: React.FC = () => {
  const [o, setO] = useState<NafsOptions | null>(null);
  const [tab, setTab] = useState<'bank' | 'readiness'>('bank');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saNafsOptions().then(setO, (e) => setError(errorText(e))); }, []);
  if (!o) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  return (
    <div data-testid="sa-nafs">
      <div className="sa-row sa-no-print">
        <h1 className="sa-h1">التدريب على نمط نافس</h1>
        <button className={`sa-tab ${tab === 'bank' ? 'sa-tab--on' : ''}`} onClick={() => setTab('bank')} data-testid="sa-nafs-tab-bank">بنك الأسئلة</button>
        <button className={`sa-tab ${tab === 'readiness' ? 'sa-tab--on' : ''}`} onClick={() => setTab('readiness')} data-testid="sa-nafs-tab-readiness">تقرير الاستعداد</button>
      </div>
      <p className="sa-warn-box" data-testid="sa-nafs-disclaimer">{o.disclaimer}</p>
      <p className="sa-muted">المجالات من: <a href={o.source.url} target="_blank" rel="noreferrer">{o.source.title}</a> — {o.source.edition}. {o.formatNote}</p>
      {tab === 'bank' ? <Bank o={o} /> : <Readiness o={o} />}
    </div>
  );
};

const Bank: React.FC<{ o: NafsOptions }> = ({ o }) => {
  const [grade, setGrade] = useState(9);
  const subjects = o.grades.find((g) => g.grade === grade)!.subjects;
  const [subject, setSubject] = useState('math');
  const subj = subjects.find((s) => s.key === subject) ?? subjects[0];
  const subs = subj.domains.flatMap((d) => d.subdomains.map((x) => ({ ...x, domain: d.label })));
  const [subdomain, setSubdomain] = useState(subs[0].key);
  const [bloom, setBloom] = useState(3);
  const [count, setCount] = useState(3);
  const [status, setStatus] = useState('');
  const [items, setItems] = useState<NafsItem[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [curriculumId, setCurriculumId] = useState(o.curricula[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<NafsItem | 'new' | null>(null);
  useEffect(() => { if (!subs.some((x) => x.key === subdomain)) setSubdomain(subs[0].key); }, [grade, subject]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!subjects.some((s) => s.key === subject)) setSubject(subjects[0].key); }, [grade]); // eslint-disable-line react-hooks/exhaustive-deps
  const load = () => saNafsItems({ grade, subject: subj.key, status }).then((r) => setItems(r.items), (e) => setMsg({ ok: false, text: errorText(e) }));
  useEffect(() => { void load(); }, [grade, subj.key, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (f: () => Promise<void>) => { setBusy(true); setMsg(null); try { await f(); } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); } };
  const generate = () => run(async () => { const r = await saNafsGenerate({ grade, subject: subj.key, subdomain, bloom, count }); setMsg(r.notice ? { ok: false, text: r.notice } : { ok: true, text: `صاغ الذكاء الاصطناعي ${r.items.length} أسئلة مسودة. راجع كل سؤال ثم اعتمده.` }); await load(); });
  const review = (id: string, d: 'approve' | 'reject') => run(async () => { await saNafsReview(id, d); await load(); });
  const practice = () => run(async () => { const r = await saNafsPractice({ itemIds: picked, curriculumId }); setPicked([]); setMsg({ ok: true, text: `أُنشئ اختبار تدريبي مسودة: «${r.title}». انشره وأسنده إلى الفصل من صفحة الاختبارات.` }); });
  const approved = items.filter((i) => i.status === 'approved');

  return (
    <>
      {o.canWrite && (
        <section className="sa-card sa-no-print">
          <h2 className="sa-h2">صياغة أسئلة تدريبية</h2>
          <p className="sa-muted">{o.gradeNote}</p>
          <div className="sa-grid">
            <label className="sa-field">مستوى نافس<select value={grade} onChange={(e) => setGrade(Number(e.target.value))} data-testid="sa-nafs-grade">{o.grades.map((g) => <option key={g.grade} value={g.grade}>الصف {g.grade}</option>)}</select></label>
            <label className="sa-field">المادة<select value={subj.key} onChange={(e) => setSubject(e.target.value)} data-testid="sa-nafs-subject">{subjects.map((s) => <option key={s.key} value={s.key}>{s.label} ({s.questions} سؤالاً في الاختبار)</option>)}</select></label>
            <label className="sa-field">المجال الفرعي<select value={subdomain} onChange={(e) => setSubdomain(e.target.value)} data-testid="sa-nafs-subdomain">{subs.map((x) => <option key={x.key} value={x.key}>{x.domain}: {x.label}{x.code ? ` (${grade}-${x.code})` : ''}</option>)}</select></label>
            <label className="sa-field">مستوى بلوم<select value={bloom} onChange={(e) => setBloom(Number(e.target.value))} data-testid="sa-nafs-bloom">{o.blooms.map((b) => <option key={b.level} value={b.level}>{b.label} ({b.nafsLevel})</option>)}</select></label>
            <label className="sa-field">العدد<select value={count} onChange={(e) => setCount(Number(e.target.value))}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          </div>
          <div className="sa-row">
            <button className="sa-btn" disabled={busy} onClick={generate} data-testid="sa-nafs-generate">{busy ? 'جارٍ الصياغة…' : 'صياغة بالذكاء الاصطناعي'}</button>
            <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => setEditing('new')} data-testid="sa-nafs-write">كتابة سؤال</button>
          </div>
        </section>
      )}
      {msg && <p className={msg.ok ? 'sa-muted' : 'sa-error'} role="status" data-testid="sa-nafs-msg">{msg.text}</p>}
      {editing && <Editor key={editing === 'new' ? 'new' : editing.id} item={editing === 'new' ? null : editing} target={{ grade, subject: subj.key, subdomain, bloom }} o={o} onDone={() => { setEditing(null); void load(); }} />}
      <section className="sa-card">
        <div className="sa-row">
          <h2 className="sa-h2">بنك المدرسة</h2>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="الحالة"><option value="">كل الحالات</option><option value="draft">مسودة</option><option value="approved">معتمد</option><option value="rejected">مرفوض</option></select>
        </div>
        {!items.length && <p className="sa-muted">لا توجد أسئلة بعد.</p>}
        {items.map((it) => (
          <article key={it.id} className="sa-nafs-item" data-testid="sa-nafs-item" data-status={it.status}>
            <div className="sa-row">
              {o.canWrite && it.status === 'approved' && <input type="checkbox" checked={picked.includes(it.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, it.id] : picked.filter((x) => x !== it.id))} aria-label="إضافة إلى الاختبار التدريبي" data-testid="sa-nafs-pick" />}
              <span className={`sa-badge ${it.status === 'approved' ? 'sa-badge--ok' : it.status === 'rejected' ? 'sa-badge--bad' : 'sa-badge--warn'}`}>{it.status === 'approved' ? 'معتمد' : it.status === 'rejected' ? 'مرفوض' : 'مسودة'}</span>
              <span className="sa-muted">{it.domainLabel} ← {it.subdomainLabel}{it.code ? ` (${it.code})` : ''} · {it.bloomLabel} ({it.nafsLevel}) · {it.draftedBy === 'ai' ? 'صاغه الذكاء الاصطناعي' : it.draftedBy === 'seed' ? 'بيانات العرض' : 'كتبه معلم'}</span>
            </div>
            {it.passage && <p className="sa-nafs-passage">{it.passage}</p>}
            <p><strong>{it.stem}</strong></p>
            <ol className="sa-nafs-options">{it.options.map((x, i) => <li key={i} className={i === it.answerIndex ? 'sa-nafs-answer' : ''}>{LETTERS[i]}) {x}{i === it.answerIndex ? ' ✔' : ''}</li>)}</ol>
            {!!it.checks.problems.length && <ul className="sa-error" data-testid="sa-nafs-problems">{it.checks.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
            {!!it.checks.warnings.length && <ul className="sa-muted">{it.checks.warnings.map((p, i) => <li key={i}>تنبيه: {p}</li>)}</ul>}
            {o.canWrite && (
              <div className="sa-row sa-no-print">
                {it.status !== 'approved' && <button className="sa-btn" disabled={busy || !it.checks.ok} onClick={() => review(it.id, 'approve')} data-testid="sa-nafs-approve">اعتماد</button>}
                {it.status !== 'rejected' && <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => review(it.id, 'reject')}>رفض</button>}
                <button className="sa-link" onClick={() => setEditing(it)}>تعديل</button>
              </div>
            )}
          </article>
        ))}
      </section>
      {o.canWrite && !!approved.length && (
        <section className="sa-card sa-no-print">
          <h2 className="sa-h2">اختبار تدريبي من الأسئلة المعتمدة</h2>
          <p className="sa-muted">لا يدخل الاختبار إلا ما اعتمده المعلم، ويحمل عنوانه «{o.disclaimer}».</p>
          <div className="sa-row">
            <label className="sa-field">المادة في ENARA<select value={curriculumId} onChange={(e) => setCurriculumId(e.target.value)}>{o.curricula.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <button className="sa-btn" disabled={busy || !picked.length || !curriculumId} onClick={practice} data-testid="sa-nafs-practice">إنشاء اختبار تدريبي ({picked.length})</button>
          </div>
        </section>
      )}
    </>
  );
};

const Editor: React.FC<{ item: NafsItem | null; target: { grade: number; subject: string; subdomain: string; bloom: number }; o: NafsOptions; onDone: () => void }> = ({ item, target, o, onDone }) => {
  const [stem, setStem] = useState(item?.stem ?? '');
  const [passage, setPassage] = useState(item?.passage ?? '');
  const [options, setOptions] = useState<string[]>(item?.options.length === 4 ? item.options : ['', '', '', '']);
  const [answerIndex, setAnswer] = useState(item?.answerIndex ?? 0);
  const [error, setError] = useState<string | null>(null);
  const t = item ? { grade: item.grade, subject: item.subject, subdomain: item.subdomain, bloom: item.bloom } : target;
  const save = async () => { setError(null); try { await saNafsSave({ ...t, stem, passage, options, answerIndex }, item?.id); onDone(); } catch (e) { setError(errorText(e)); } };
  const where = o.grades.find((g) => g.grade === t.grade)?.subjects.find((s) => s.key === t.subject);
  return (
    <section className="sa-card" data-testid="sa-nafs-editor">
      <h2 className="sa-h2">{item ? 'تعديل سؤال' : 'سؤال جديد'} — {where?.label} · الصف {t.grade}</h2>
      {t.subject === 'reading' && <label className="sa-field">النص المقروء (من تأليف المدرسة)<textarea rows={4} value={passage} onChange={(e) => setPassage(e.target.value)} /></label>}
      <label className="sa-field">نص السؤال<textarea rows={2} value={stem} onChange={(e) => setStem(e.target.value)} data-testid="sa-nafs-stem" /></label>
      {options.map((x, i) => (
        <label key={i} className="sa-row"><input type="radio" name="nafs-answer" checked={answerIndex === i} onChange={() => setAnswer(i)} aria-label={`الإجابة الصحيحة ${LETTERS[i]}`} /> {LETTERS[i]}) <input value={x} onChange={(e) => setOptions(options.map((y, k) => (k === i ? e.target.value : y)))} data-testid={`sa-nafs-option-${i}`} /></label>
      ))}
      {error && <p className="sa-error">{error}</p>}
      <div className="sa-row"><button className="sa-btn" onClick={save} data-testid="sa-nafs-save">حفظ وفحص</button><button className="sa-btn sa-btn--ghost" onClick={onDone}>إلغاء</button></div>
    </section>
  );
};

const Readiness: React.FC<{ o: NafsOptions }> = ({ o }) => {
  const [classId, setClassId] = useState('all');
  const [r, setR] = useState<NafsReadiness | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saNafsReadiness(classId).then(setR, (e) => setError(errorText(e))); }, [classId]);
  const cell = (c: NafsReadiness['students'][number]['domains'][number]) => (c.level ? <span className={`sa-badge ${LEVEL_CLASS[c.level]}`}>{c.label} {c.pct}٪</span> : <span className="sa-muted">{c.answered ? `${c.pct}٪ (${c.answered})` : '—'}</span>);
  const bySubject = useMemo(() => [...new Set((r?.domains ?? []).map((d) => d.subject))], [r]);
  if (!r) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  return (
    <section className="sa-card" data-testid="sa-nafs-readiness">
      <div className="sa-row sa-no-print">
        <label className="sa-field">الفصل<select value={classId} onChange={(e) => setClassId(e.target.value)}><option value="all">كل فصولي</option>{o.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()}>طباعة</button>
      </div>
      <p className="sa-muted">{r.disclaimer}. {r.note}</p>
      {!r.domains.length ? <p className="sa-muted">لا توجد نتائج لاختبارات تدريبية على نمط نافس بعد.</p> : (
        <>
          <h3 className="sa-h3">الفصل حسب المجال</h3>
          <table className="sa-table" data-testid="sa-nafs-class">
            <thead><tr>{r.domains.map((d) => <th key={d.key}>{bySubject.length > 1 ? `${d.subject}: ` : ''}{d.label}</th>)}</tr></thead>
            <tbody><tr>{r.classReadiness.map((c) => <td key={c.domain}>{cell(c)}</td>)}</tr></tbody>
          </table>
          <h3 className="sa-h3">الطلاب حسب المجال</h3>
          <table className="sa-table" data-testid="sa-nafs-students">
            <thead><tr><th>الطالب</th>{r.domains.map((d) => <th key={d.key}>{d.label}</th>)}</tr></thead>
            <tbody>{r.students.map((s) => <tr key={s.id}><td>{s.name}</td>{s.domains.map((c) => <td key={c.domain}>{cell(c)}</td>)}</tr>)}</tbody>
          </table>
        </>
      )}
    </section>
  );
};

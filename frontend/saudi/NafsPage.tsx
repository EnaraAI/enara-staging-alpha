import React, { useEffect, useState } from 'react';
import { errorText, saNafsBalance, saNafsItemImage, saNafsItemImageRemove, saNafsGenerate, saNafsItems, saNafsOfficial, saNafsOptions, saNafsPractice, saNafsReadiness, saNafsReview, saNafsSave, type NafsBalance, type NafsItem, type NafsOfficialItem, type NafsOptions, type NafsReadiness, type NafsSubjectDef } from './api';

// NAFS-style practice (Saudi pack PR 12; outcome level since PR 13): the official 2026 outcomes and indicators (ETEC), items that target one
// outcome (drafted by AI as «مسودة للمعلم», or written by a teacher), free checks, teacher approval before any learner sees an item, practice
// tests balanced by the DERIVED share of outcomes (never an official weight), readiness by branch, sub-branch and outcome, and links to
// ETEC's own practice forms (links only). ENARA supports the teacher; the teacher decides. Never presented as official items.
const LETTERS = ['أ', 'ب', 'ج', 'د'];
const LEVEL_CLASS: Record<string, string> = { ready: 'sa-badge--ok', near: 'sa-badge--near', support: 'sa-badge--bad' };

export const NafsPage: React.FC = () => {
  const [o, setO] = useState<NafsOptions | null>(null);
  const [tab, setTab] = useState<'bank' | 'catalogue' | 'readiness'>('bank');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saNafsOptions().then(setO, (e) => setError(errorText(e))); }, []);
  if (!o) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  return (
    <div data-testid="sa-nafs">
      <div className="sa-row sa-no-print">
        <h1 className="sa-h1">التدريب على نمط نافس</h1>
        <button className={`sa-tab ${tab === 'bank' ? 'sa-tab--on' : ''}`} onClick={() => setTab('bank')} data-testid="sa-nafs-tab-bank">بنك الأسئلة</button>
        <button className={`sa-tab ${tab === 'catalogue' ? 'sa-tab--on' : ''}`} onClick={() => setTab('catalogue')} data-testid="sa-nafs-tab-catalogue">نواتج التعلم الرسمية</button>
        <button className={`sa-tab ${tab === 'readiness' ? 'sa-tab--on' : ''}`} onClick={() => setTab('readiness')} data-testid="sa-nafs-tab-readiness">تقرير الاستعداد</button>
      </div>
      <p className="sa-muted" data-testid="sa-nafs-source">
        <span className="sa-badge sa-badge--ok">مصدر رسمي</span> <a href={o.source.url} target="_blank" rel="noreferrer">{o.source.title}</a> — {o.source.issuer} — {o.source.edition} — {o.source.date}. {o.counts.outcomes} ناتجاً و{o.counts.indicators} مؤشراً. {o.formatNote}
      </p>
      {tab === 'bank' && <Bank o={o} />}
      {tab === 'catalogue' && <Catalogue o={o} />}
      {tab === 'readiness' && <Readiness o={o} />}
      <OfficialForms o={o} />
    </div>
  );
};

const OfficialForms: React.FC<{ o: NafsOptions }> = ({ o }) => (
  <section className="sa-card" data-testid="sa-nafs-official-forms">
    <h2 className="sa-h2">{o.officialForms.title}</h2>
    <p className="sa-muted">{o.officialForms.note}</p>
    <ul>
      {[3, 6, 9].map((g) => (
        <li key={g}>الصف {g === 3 ? 'الثالث الابتدائي' : g === 6 ? 'السادس الابتدائي' : 'الثالث المتوسط'}: {o.officialForms.forms.filter((f) => f.grade === g).map((f, i) => (
          <React.Fragment key={f.url}>{i ? ' · ' : ''}<a href={f.url} target="_blank" rel="noreferrer">{f.lang === 'ar' ? `نموذج التهيئة ${f.form}` : `Preparation form ${f.form} (English)`}</a></React.Fragment>
        ))}</li>
      ))}
      <li><a href={o.officialForms.guide.url} target="_blank" rel="noreferrer">{o.officialForms.guide.title}</a> — {o.officialForms.guide.edition}</li>
    </ul>
  </section>
);

function useTarget(o: NafsOptions) {
  const [grade, setGrade] = useState(9);
  const subjects = o.grades.find((g) => g.grade === grade)!.subjects;
  const [subject, setSubject] = useState('math');
  const subj: NafsSubjectDef = subjects.find((s) => s.key === subject) ?? subjects[0];
  const outcomes = subj.branches.flatMap((b) => b.subBranches.flatMap((sb) => sb.outcomes.map((x) => ({ ...x, branch: b, subBranch: sb }))));
  const [outcome, setOutcome] = useState(outcomes[0].code);
  useEffect(() => { if (!subjects.some((s) => s.key === subject)) setSubject(subjects[0].key); }, [grade]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!outcomes.some((x) => x.code === outcome)) setOutcome(outcomes[0].code); }, [grade, subj.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { grade, setGrade, subjects, subj, setSubject, outcomes, outcome: outcomes.find((x) => x.code === outcome) ?? outcomes[0], setOutcome };
}

const Bank: React.FC<{ o: NafsOptions }> = ({ o }) => {
  const t = useTarget(o);
  const [bloom, setBloom] = useState(3);
  const [count, setCount] = useState(3);
  const [status, setStatus] = useState('');
  const [items, setItems] = useState<NafsItem[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [curriculumId, setCurriculumId] = useState(o.curricula[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState<NafsItem | 'new' | null>(null);
  const [balance, setBalance] = useState<NafsBalance | null>(null);
  const [withOfficial, setWithOfficial] = useState(false);
  const load = () => saNafsItems({ grade: t.grade, subject: t.subj.key, status }).then((r) => setItems(r.items), (e) => setMsg({ ok: false, text: errorText(e) }));
  useEffect(() => { void load(); setBalance(null); }, [t.grade, t.subj.key, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (f: () => Promise<void>) => { setBusy(true); setMsg(null); try { await f(); } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); } };
  const generate = () => run(async () => { const r = await saNafsGenerate({ outcome: t.outcome.code, bloom, count }); setMsg(r.notice ? { ok: false, text: r.notice } : { ok: true, text: `أُضيفت ${r.items.length} أسئلة «${o.aiDraftLabel}». راجع كل سؤال، وعدّله إن لزم، ثم اعتمده أو ارفضه.` }); await load(); });
  const review = (id: string, d: 'approve' | 'reject') => run(async () => { await saNafsReview(id, d); await load(); });
  const balanced = () => run(async () => { const b = await saNafsBalance(t.grade, t.subj.key, t.subj.questions, withOfficial); setBalance(b); setPicked(b.ids); });
  const practice = () => run(async () => { const r = await saNafsPractice({ itemIds: picked, curriculumId }); setPicked([]); setMsg({ ok: true, text: `أُنشئ اختبار تدريبي مسودة: «${r.title}»${r.official ? ` (منها ${r.official} من النماذج الرسمية)` : ''}. انشره وأسنده إلى الفصل من صفحة الاختبارات.` }); });
  const approved = items.filter((i) => i.status === 'approved');
  const pick = (id: string, on: boolean) => setPicked(on ? [...picked, id] : picked.filter((x) => x !== id));

  return (
    <>
      <section className="sa-card sa-no-print">
        <h2 className="sa-h2">ناتج التعلم المستهدف</h2>
        <p className="sa-muted">{o.gradeNote}</p>
        <div className="sa-grid">
          <label className="sa-field">مستوى نافس<select value={t.grade} onChange={(e) => t.setGrade(Number(e.target.value))} data-testid="sa-nafs-grade">{o.grades.map((g) => <option key={g.grade} value={g.grade}>الصف {g.grade}</option>)}</select></label>
          <label className="sa-field">المادة<select value={t.subj.key} onChange={(e) => t.setSubject(e.target.value)} data-testid="sa-nafs-subject">{t.subjects.map((s) => <option key={s.key} value={s.key}>{s.label} ({s.questions} سؤالاً في الاختبار الرسمي)</option>)}</select></label>
          <label className="sa-field">ناتج التعلم<select value={t.outcome.code} onChange={(e) => t.setOutcome(e.target.value)} data-testid="sa-nafs-outcome">
            {t.subj.branches.map((b) => b.subBranches.map((sb) => (
              <optgroup key={`${b.code}:${sb.code}`} label={`${b.code}. ${b.name} ← ${sb.code} ${sb.name}`}>
                {sb.outcomes.map((x) => <option key={x.code} value={x.code}>{x.code} — {x.text.slice(0, 90)}{x.text.length > 90 ? '…' : ''}</option>)}
              </optgroup>
            )))}
          </select></label>
          <label className="sa-field">مستوى بلوم<select value={bloom} onChange={(e) => setBloom(Number(e.target.value))} data-testid="sa-nafs-bloom">{o.blooms.map((b) => <option key={b.level} value={b.level}>{b.label} ({t.subj.levels[b.level <= 2 ? 0 : b.level === 3 ? 1 : 2]})</option>)}</select></label>
          <label className="sa-field">العدد<select value={count} onChange={(e) => setCount(Number(e.target.value))} data-testid="sa-nafs-count">{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        </div>
        <div className="sa-nafs-outcome" data-testid="sa-nafs-outcome-text">
          <strong>{t.outcome.code}</strong> {t.outcome.text}
          <ol>{t.outcome.indicators.map((x, i) => <li key={i}>{x}</li>)}</ol>
          {t.outcome.subBranch.note && <p className="sa-muted">ملاحظة على الوثيقة: {t.outcome.subBranch.note}</p>}
        </div>
        {o.canWrite && (
          <div className="sa-row">
            <button className="sa-btn" disabled={busy} onClick={generate} data-testid="sa-nafs-generate">{busy ? 'جارٍ الصياغة…' : `صياغة ${o.aiDraftLabel} بالذكاء الاصطناعي`}</button>
            <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => setEditing('new')} data-testid="sa-nafs-write">كتابة سؤال</button>
          </div>
        )}
      </section>
      {msg && <p className={msg.ok ? 'sa-muted' : 'sa-error'} role="status" data-testid="sa-nafs-msg">{msg.text}</p>}
      {editing && <Editor key={editing === 'new' ? 'new' : editing.id} item={editing === 'new' ? null : editing} outcome={editing === 'new' ? t.outcome.code : editing.outcome ?? t.outcome.code} subject={editing === 'new' ? t.subj.key : editing.subject} onDone={() => { setEditing(null); void load(); }} />}
      <section className="sa-card">
        <div className="sa-row">
          <h2 className="sa-h2">بنك المدرسة: {t.subj.label}، الصف {t.grade}</h2>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="الحالة"><option value="">كل الحالات</option><option value="draft">مسودة</option><option value="approved">معتمد</option><option value="rejected">مرفوض</option></select>
        </div>
        {!items.length && <p className="sa-muted">لا توجد أسئلة بعد.</p>}
        {items.map((it) => (
          <article key={it.id} className="sa-nafs-item" data-testid="sa-nafs-item" data-status={it.status}>
            <div className="sa-row">
              {o.canWrite && it.status === 'approved' && <input type="checkbox" checked={picked.includes(it.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, it.id] : picked.filter((x) => x !== it.id))} aria-label="إضافة إلى الاختبار التدريبي" data-testid="sa-nafs-pick" />}
              <span className={`sa-badge ${it.status === 'approved' ? 'sa-badge--ok' : it.status === 'rejected' ? 'sa-badge--bad' : 'sa-badge--warn'}`} data-testid="sa-nafs-status">{it.status === 'approved' ? 'معتمد من المعلم' : it.status === 'rejected' ? 'مرفوض' : it.label ?? 'مسودة'}</span>
              <span className="sa-muted">{it.outcome ?? '—'} · {it.branchLabel} ← {it.subBranchLabel} · {it.bloomLabel} ({it.nafsLevel}) · {it.draftedBy === 'ai' ? 'صاغه الذكاء الاصطناعي' : it.draftedBy === 'seed' ? 'بيانات العرض' : 'كتبه معلم'}</span>
            </div>
            {it.passage && <p className="sa-nafs-passage">{it.passage}</p>}
            <p><strong>{it.stem}</strong></p>
            {it.image && <img className="sa-nafs-img" src={it.image.url} alt={it.image.alt} loading="lazy" data-testid="sa-nafs-item-image" />}
            <ol className="sa-nafs-options">{it.options.map((x, i) => <li key={i} className={i === it.answerIndex ? 'sa-nafs-answer' : ''}>{LETTERS[i]}) {x}{i === it.answerIndex ? ' ✔' : ''}</li>)}</ol>
            {it.judge && (
              <div className="sa-nafs-judge" data-testid="sa-nafs-judge" data-flagged={it.judge.flagged ? 'true' : 'false'}>
                <span className="sa-badge" data-testid="sa-nafs-judge-score">تقويم المحكّم الآلي: {it.judge.score === null ? 'لم يُقوَّم' : `${it.judge.score} من 100`}</span>
                {it.judge.flagged && <span className="sa-badge sa-badge--bad" data-testid="sa-nafs-judge-flag">مُعلَّم للمراجعة</span>}
                <span className="sa-muted"> المحاولات: {it.judge.attempts}{it.judge.outcomeScore !== null ? ` · المطابقة للناتج ${it.judge.outcomeScore}/5 · للمعايير ${it.judge.rubricScore}/5` : ''}{it.judge.keyAgrees === false ? ' · لم يوافق المحكّم على المفتاح' : ''}</span>
                {!!it.judge.reasons.length && <ul className="sa-muted" data-testid="sa-nafs-judge-reasons">{it.judge.reasons.map((x, k) => <li key={k}>{x}</li>)}</ul>}
                <span className="sa-muted sa-th-muted">{it.judge.label}</span>
              </div>
            )}
            {!!it.checks.problems.length && <ul className="sa-error" data-testid="sa-nafs-problems">{it.checks.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
            {!!it.checks.warnings.length && <ul className="sa-muted">{it.checks.warnings.map((p, i) => <li key={i}>تنبيه: {p}</li>)}</ul>}
            {o.canWrite && (
              <div className="sa-row sa-no-print">
                {it.status !== 'approved' && <button className="sa-btn" disabled={busy || !it.checks.ok} onClick={() => review(it.id, 'approve')} data-testid="sa-nafs-approve">اعتماد</button>}
                {it.status !== 'rejected' && <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => review(it.id, 'reject')}>رفض</button>}
                <button className="sa-link" onClick={() => setEditing(it)} data-testid="sa-nafs-edit">تعديل</button>
              </div>
            )}
          </article>
        ))}
      </section>
      <OfficialBank o={o} grade={t.grade} subject={t.subj.key} picked={picked} onPick={pick} />
      {o.canWrite && (!!approved.length || picked.length > 0) && (
        <section className="sa-card sa-no-print" data-testid="sa-nafs-build">
          <h2 className="sa-h2">اختبار تدريبي من الأسئلة المعتمدة</h2>
          <p className="sa-muted">لا يدخل الاختبار إلا ما اعتمده المعلم، ويحمل عنوانه «{o.disclaimer}». عدد أسئلة القسم في الاختبار الرسمي: {t.subj.questions} (<a href={o.countsSource.url} target="_blank" rel="noreferrer">{o.countsSource.title} {o.countsSource.edition}</a>).</p>
          <div className="sa-row">
            <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={balanced} data-testid="sa-nafs-balance">اختيار متوازن حسب المجالات</button>
            <label className="sa-row"><input type="checkbox" checked={withOfficial} onChange={(e) => setWithOfficial(e.target.checked)} /> تضمين أسئلة {o.officialSource}</label>
          </div>
          {balance && (
            <table className="sa-table" data-testid="sa-nafs-balance-plan">
              <thead><tr><th>المجال</th><th>النسبة ({balance.label})</th><th>المطلوب من {balance.n}</th><th>المتاح المعتمد</th></tr></thead>
              <tbody>{balance.plan.map((p) => <tr key={p.branch}><td>{p.branch}. {p.name}</td><td>{p.share}٪</td><td>{p.want}</td><td className={p.got < p.want ? 'sa-error' : ''}>{p.got}</td></tr>)}</tbody>
            </table>
          )}
          <div className="sa-row">
            <label className="sa-field">المادة في ENARA<select value={curriculumId} onChange={(e) => setCurriculumId(e.target.value)}>{o.curricula.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
            <button className="sa-btn" disabled={busy || !picked.length || !curriculumId} onClick={practice} data-testid="sa-nafs-practice">إنشاء اختبار تدريبي ({picked.length})</button>
          </div>
        </section>
      )}
    </>
  );
};

const Editor: React.FC<{ item: NafsItem | null; outcome: string; subject: string; onDone: () => void }> = ({ item, outcome, subject, onDone }) => {
  const [stem, setStem] = useState(item?.stem ?? '');
  const [passage, setPassage] = useState(item?.passage ?? '');
  const [options, setOptions] = useState<string[]>(item?.options.length === 4 ? item.options : ['', '', '', '']);
  const [answerIndex, setAnswer] = useState(item?.answerIndex ?? 0);
  const [error, setError] = useState<string | null>(null);
  const bloom = item?.bloom ?? 3;
  const save = async () => { setError(null); try { await saNafsSave({ outcome, bloom, stem, passage, options, answerIndex }, item?.id); onDone(); } catch (e) { setError(errorText(e)); } };
  return (
    <section className="sa-card" data-testid="sa-nafs-editor">
      <h2 className="sa-h2">{item ? 'تعديل سؤال' : 'سؤال جديد'} — الناتج {outcome}</h2>
      {subject === 'reading' && <label className="sa-field">النص المقروء (من تأليف المدرسة)<textarea rows={4} value={passage} onChange={(e) => setPassage(e.target.value)} /></label>}
      <label className="sa-field">نص السؤال<textarea rows={2} value={stem} onChange={(e) => setStem(e.target.value)} data-testid="sa-nafs-stem" /></label>
      {options.map((x, i) => (
        <label key={i} className="sa-row"><input type="radio" name="nafs-answer" checked={answerIndex === i} onChange={() => setAnswer(i)} aria-label={`الإجابة الصحيحة ${LETTERS[i]}`} /> {LETTERS[i]}) <input value={x} onChange={(e) => setOptions(options.map((y, k) => (k === i ? e.target.value : y)))} data-testid={`sa-nafs-option-${i}`} /></label>
      ))}
      {item && <ItemImage item={item} onChanged={onDone} />}
      {error && <p className="sa-error">{error}</p>}
      <div className="sa-row"><button className="sa-btn" onClick={save} data-testid="sa-nafs-save">حفظ وفحص</button><button className="sa-btn sa-btn--ghost" onClick={onDone}>إلغاء</button></div>
    </section>
  );
};

const Catalogue: React.FC<{ o: NafsOptions }> = ({ o }) => {
  const [grade, setGrade] = useState(9);
  const subjects = o.grades.find((g) => g.grade === grade)!.subjects;
  return (
    <section className="sa-card" data-testid="sa-nafs-catalogue">
      <div className="sa-row"><h2 className="sa-h2">نواتج التعلم الرسمية</h2>
        <select value={grade} onChange={(e) => setGrade(Number(e.target.value))} aria-label="الصف">{o.grades.map((g) => <option key={g.grade} value={g.grade}>الصف {g.grade}</option>)}</select></div>
      {subjects.map((s) => (
        <div key={s.key} data-testid={`sa-nafs-cat-${s.key}`}>
          <h3 className="sa-h3">{s.label} (المجال {s.domainCode}) — {s.outcomeCount} ناتجاً، {s.indicatorCount} مؤشراً؛ {s.questions} سؤالاً في الاختبار الرسمي</h3>
          <table className="sa-table">
            <thead><tr><th>المجال</th><th>النواتج</th><th className="sa-th-muted">مشتق من عدد النواتج</th><th className="sa-th-muted">مستنتج من النماذج ({s.formDistribution.items} سؤالاً)</th></tr></thead>
            <tbody>{s.branches.map((b) => {
              const f = s.formDistribution.branches.find((x) => x.code === b.code);
              return <tr key={b.code}><td>{b.code}. {b.name}</td><td>{b.share.outcomes}</td><td data-testid="sa-nafs-share">{b.share.share}٪</td><td data-testid="sa-nafs-form-share">{f ? `${f.share}٪ (${f.n})` : '0٪'}</td></tr>;
            })}</tbody>
          </table>
          <p className="sa-muted" data-testid="sa-nafs-form-note">مستنتج من النماذج: {s.formDistribution.items} سؤالاً من {s.formDistribution.forms.length} نماذج{s.formDistribution.fullLength ? '' : '؛ لا يُستخدم في الموازنة لأن النماذج أقصر من الاختبار'}.</p>
          {s.branches.map((b) => b.subBranches.map((sb) => (
            <details key={`${b.code}:${sb.code}`} className="sa-nafs-sb">
              <summary>{b.code}. {b.name} ← {sb.code} {sb.name}{sb.named ? '' : ' *'}</summary>
              {sb.note && <p className="sa-muted">ملاحظة على الوثيقة: {sb.note}</p>}
              <ul>{sb.outcomes.map((x) => <li key={x.code}><strong>{x.code}</strong> {x.text}<ol>{x.indicators.map((y, i) => <li key={i}>{y}</li>)}</ol></li>)}</ul>
            </details>
          )))}
        </div>
      ))}
    </section>
  );
};

const Readiness: React.FC<{ o: NafsOptions }> = ({ o }) => {
  const [classId, setClassId] = useState('all');
  const [r, setR] = useState<NafsReadiness | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saNafsReadiness(classId).then(setR, (e) => setError(errorText(e))); }, [classId]);
  const cell = (c: { level: string | null; label: string; pct: number | null; answered: number }) => (c.level ? <span className={`sa-badge ${LEVEL_CLASS[c.level]}`}>{c.label} {c.pct}٪</span> : <span className="sa-muted">{c.answered ? `${c.pct}٪ (${c.answered})` : '—'}</span>);
  if (!r) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  const indent = { branch: 0, subBranch: 1, outcome: 2 } as const;
  return (
    <section className="sa-card" data-testid="sa-nafs-readiness">
      <div className="sa-row sa-no-print">
        <label className="sa-field">الفصل<select value={classId} onChange={(e) => setClassId(e.target.value)}><option value="all">كل فصولي</option>{o.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()}>طباعة</button>
      </div>
      <p className="sa-muted">{r.disclaimer}. {r.note}</p>
      {!r.rows.length ? <p className="sa-muted">لا توجد نتائج لاختبارات تدريبية على نمط نافس بعد.</p> : (
        <>
          <h3 className="sa-h3">الفصل: المجال، والمجال الفرعي، وناتج التعلم</h3>
          <table className="sa-table" data-testid="sa-nafs-class">
            <thead><tr><th>المستوى</th><th>الرمز</th><th>البيان</th><th>الاستعداد</th></tr></thead>
            <tbody>{r.rows.map((x) => (
              <tr key={x.key} data-kind={x.kind}>
                <td>{x.kind === 'branch' ? 'مجال' : x.kind === 'subBranch' ? 'مجال فرعي' : 'ناتج تعلم'}</td>
                <td>{x.code}</td>
                <td style={{ paddingInlineStart: `${indent[x.kind] * 16 + 8}px` }}>{x.kind === 'branch' ? `${x.subject}: ${x.name}` : x.name}</td>
                <td>{cell(x)}</td>
              </tr>
            ))}</tbody>
          </table>
          <h3 className="sa-h3">الطلاب حسب المجال</h3>
          <table className="sa-table" data-testid="sa-nafs-students">
            <thead><tr><th>الطالب</th>{r.domains.map((d) => <th key={d.key}>{d.code}. {d.label}</th>)}</tr></thead>
            <tbody>{r.students.map((s) => <tr key={s.id}><td>{s.name}</td>{s.domains.map((c) => <td key={c.domain}>{cell(c)}</td>)}</tr>)}</tbody>
          </table>
        </>
      )}
    </section>
  );
};

const OfficialBank: React.FC<{ o: NafsOptions; grade: number; subject: string; picked: string[]; onPick: (id: string, on: boolean) => void }> = ({ o, grade, subject, picked, onPick }) => {
  const [lang, setLang] = useState('ar');
  const [data, setData] = useState<{ forms: { id: string; title: string; year: number; url: string }[]; items: NafsOfficialItem[] } | null>(null);
  useEffect(() => { saNafsOfficial(grade, subject, lang).then(setData, () => setData(null)); }, [grade, subject, lang]);
  if (!data) return null;
  return (
    <section className="sa-card sa-nafs-official" data-testid="sa-nafs-official-bank">
      <div className="sa-row">
        <h2 className="sa-h2">{o.officialSource}</h2>
        <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="لغة النموذج"><option value="ar">النماذج العربية</option><option value="en">النماذج الإنجليزية (المدارس العالمية)</option></select>
      </div>
      <p className="sa-muted">أسئلة منقولة كما نشرتها الهيئة، في مصدر مستقل للقراءة فقط، منفصل عن بنك المدرسة وعن مسودات الذكاء الاصطناعي. الصورة هي النص المطبوع المرجعي. يختار المعلم ما يدخل الاختبار التدريبي.</p>
      {!data.items.length && <p className="sa-muted">لا توجد أسئلة رسمية لهذه المادة في هذا الصف.</p>}
      {data.items.map((it) => (
        <article key={it.id} className="sa-nafs-item" data-testid="sa-nafs-official-item">
          <div className="sa-row">
            {o.canWrite && it.usable && <input type="checkbox" checked={picked.includes(it.id)} onChange={(e) => onPick(it.id, e.target.checked)} aria-label="إضافة إلى الاختبار التدريبي" data-testid="sa-nafs-official-pick" />}
            <span className="sa-badge sa-badge--ok">رسمي — كما نُشر</span>
            <span className="sa-muted"><a href={it.source.url} target="_blank" rel="noreferrer">{it.source.title}</a> — {it.source.year} — السؤال {it.n}، ص {it.source.page}</span>
          </div>
          <div className="sa-row sa-muted">
            <span>{it.branch ? `${it.branch}. ${it.branchLabel}` : 'المجال غير محدد'}{it.subBranchLabel ? ` ← ${it.subBranch} ${it.subBranchLabel}` : ''}{it.outcome ? ` ← ${it.outcome}` : ''}</span>
            <span className={`sa-badge ${it.mapping === 'واضح' ? 'sa-badge--ok' : 'sa-badge--warn'}`} title={it.mappingNote}>الربط: {it.mapping}</span>
            {it.imageOnly && <span className="sa-badge sa-badge--warn" data-testid="sa-nafs-official-image-only">يُعرض للطالب صورةً كما طُبع</span>}
          </div>
          {it.passage && <details><summary>النص المقروء</summary><img className="sa-nafs-img" src={it.passage.image} alt="النص المقروء كما طُبع في النموذج" loading="lazy" /></details>}
          <img className="sa-nafs-img" src={it.image} alt={`السؤال ${it.n} كما طُبع في النموذج`} loading="lazy" />
          <p className="sa-muted">الإجابة الصحيحة: {it.answerIndex === null ? 'غير محددة — يحددها المعلم' : (it.lang === 'ar' ? ['أ', 'ب', 'ج', 'د'] : ['A', 'B', 'C', 'D'])[it.answerIndex]}</p>
        </article>
      ))}
    </section>
  );
};

// PR 14: a teacher's image for one of the school's items (png, jpg or webp, up to 2 MB) with its alt text. The item goes back to draft.
const ItemImage: React.FC<{ item: NafsItem; onChanged: () => void }> = ({ item, onChanged }) => {
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState(item.image?.alt ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = async () => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setError('حجم الصورة أكبر من 2 ميغابايت'); return; }
    setBusy(true); setError(null);
    try { await saNafsItemImage(item.id, file, alt); onChanged(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const remove = async () => { setBusy(true); try { await saNafsItemImageRemove(item.id); onChanged(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  return (
    <div className="sa-card" data-testid="sa-nafs-image-box">
      <strong>صورة السؤال</strong>
      {item.image && <img className="sa-nafs-img" src={item.image.url} alt={item.image.alt} />}
      <div className="sa-grid">
        <label className="sa-field">الصورة (PNG أو JPG أو WebP، حتى 2 ميغابايت)<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="sa-nafs-image-file" /></label>
        <label className="sa-field">وصف الصورة (النص البديل)<input value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="مثل: مستطيل طوله 6 سم وعرضه 4 سم" data-testid="sa-nafs-image-alt" /></label>
      </div>
      <p className="sa-muted">بعد رفع الصورة يعود السؤال مسودةً ليعتمده المعلم من جديد.</p>
      <div className="sa-row">
        <button className="sa-btn" disabled={busy || !file || !alt.trim()} onClick={upload} data-testid="sa-nafs-image-upload">رفع الصورة</button>
        {item.image && <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={remove}>إزالة الصورة</button>}
      </div>
      {error && <p className="sa-error">{error}</p>}
    </div>
  );
};

import React, { useEffect, useRef, useState } from 'react';
import { errorText, saBuildSpec, saSaveSpec, saSpec, saSpecOptions, saSpecPreview, saSpecs, type SpecDetail, type SpecInput, type SpecPreview, type SpecSummary } from './api';
import { useTaskTimer } from './timer';

// Table of specifications (جدول المواصفات): topics (the subject's objectives) down the side, Bloom levels across the top, weights on
// both; items per cell = topic weight x level weight x number of items. The test is then built to the table from the school's own
// questions (and, if the teacher asks, AI drafts for what is missing), with a coverage warning. Both print.
type Options = Awaited<ReturnType<typeof saSpecOptions>>;

export const SpecList: React.FC<{ onOpen: (id: string) => void; onNew: () => void }> = ({ onOpen, onNew }) => {
  const [specs, setSpecs] = useState<SpecSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saSpecs().then((r) => setSpecs(r.specs), (e) => setError(errorText(e))); }, []);
  return (
    <div data-testid="sa-spec-list">
      <div className="sa-row"><h1 className="sa-h1">جداول المواصفات</h1><button className="sa-btn" onClick={onNew} data-testid="sa-spec-new">جدول جديد</button></div>
      {error && <div className="sa-card sa-error">{error}</div>}
      {specs && !specs.length && <div className="sa-card sa-muted">لا توجد جداول بعد.</div>}
      {!!specs?.length && (
        <div className="sa-card">
          <table className="sa-table">
            <thead><tr><th>العنوان</th><th>المادة</th><th>عدد الأسئلة</th><th>التغطية</th><th></th></tr></thead>
            <tbody>{specs.map((s) => <tr key={s.id}><td>{s.title}</td><td>{s.subject}</td><td>{s.totalItems}</td><td>{s.build ? `${s.build.coveragePct}٪` : '—'}</td><td><button className="sa-btn sa-btn--ghost" onClick={() => onOpen(s.id)}>فتح</button></td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const Table: React.FC<{ p: SpecPreview; edit?: { setTopic: (i: number, w: number) => void; setLevel: (lv: number, w: number) => void } }> = ({ p, edit }) => (
  <div className="sa-scroll">
    <table className="sa-table sa-spec-table" data-testid="sa-spec-table">
      <thead>
        <tr>
          <th>الموضوع / الهدف</th>
          {p.levels.map((l, j) => (
            <th key={l.level}>
              {p.labels.find((x) => x.level === l.level)?.label}
              <div className="sa-muted">{p.table.levelPct[j]}٪</div>
              {edit && <input className="sa-num sa-no-print" type="number" min={0} value={l.weight} onChange={(e) => edit.setLevel(l.level, Number(e.target.value))} data-testid={`sa-level-weight-${l.level}`} aria-label="وزن المستوى" />}
            </th>
          ))}
          <th>المجموع</th><th>الوزن</th>
        </tr>
      </thead>
      <tbody>
        {p.topics.map((t, i) => (
          <tr key={t.objectiveId}>
            <td>{t.title}{edit && <input className="sa-num sa-no-print" type="number" min={0} value={t.weight} onChange={(e) => edit.setTopic(i, Number(e.target.value))} data-testid={`sa-topic-weight-${i}`} aria-label="وزن الموضوع" />}</td>
            {p.table.cells[i].map((c, j) => {
              const short = c.items > (p.available[i]?.[j] ?? 0);
              return <td key={j} className={short ? 'sa-cell--short' : ''} data-testid={`sa-cell-${i}-${j}`}>{c.items}{edit && <div className="sa-muted sa-small sa-no-print">متوفر {p.available[i]?.[j] ?? 0}</div>}</td>;
            })}
            <td><strong>{p.table.rowTotals[i]}</strong></td><td>{p.table.topicPct[i]}٪</td>
          </tr>
        ))}
      </tbody>
      <tfoot><tr><td>المجموع</td>{p.table.colTotals.map((n, j) => <td key={j}>{n}</td>)}<td data-testid="sa-spec-total">{p.table.total}</td><td>100٪</td></tr></tfoot>
    </table>
  </div>
);

export const SpecEditor: React.FC<{ id?: string; schoolName: string; onSaved: (id: string) => void; onBack: () => void }> = ({ id, schoolName, onSaved, onBack }) => {
  const [options, setOptions] = useState<Options | null>(null);
  const [input, setInput] = useState<SpecInput | null>(null);
  const [preview, setPreview] = useState<SpecPreview | null>(null);
  const [detail, setDetail] = useState<SpecDetail | null>(null);
  const [useAi, setUseAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finishTime = useTaskTimer('spec_table', id);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    saSpecOptions().then((o) => {
      setOptions(o);
      if (id) saSpec(id).then((d) => { setDetail(d); setInput({ title: d.spec.title, curriculumId: d.spec.curriculumId, totalItems: d.spec.totalItems, topics: d.spec.topics.map((t) => ({ objectiveId: t.objectiveId, weight: t.weight })), levels: o.levels.map((l) => ({ level: l.level, weight: d.spec.levels.find((x) => x.level === l.level)?.weight ?? 0 })) }); }, (e) => setError(errorText(e)));
      else if (o.subjects[0]) setInput({ title: 'اختبار نهاية الفترة', curriculumId: o.subjects[0].curriculumId, totalItems: 20, topics: o.subjects[0].topics.map((t) => ({ objectiveId: t.objectiveId, weight: t.weight })), levels: o.levels.map((l) => ({ level: l.level, weight: l.weight })) });
    }, (e) => setError(errorText(e)));
  }, [id]);
  useEffect(() => {
    if (!input) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { saSpecPreview(input).then((p) => { setPreview(p); setError(null); }, (e) => setError(errorText(e))); }, 300);
    return () => window.clearTimeout(timer.current);
  }, [input]);

  if (!options || !input) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  if (!options.subjects.length) return <div className="sa-card sa-muted">لا توجد مواد تدرّسها.</div>;
  const subject = options.subjects.find((s) => s.curriculumId === input.curriculumId);
  const titleOf = (oid: string) => subject?.topics.find((t) => t.objectiveId === oid)?.title ?? oid;
  const save = async () => { setBusy(true); setError(null); try { const s = await saSaveSpec(input, id); onSaved(s.id); if (id) setDetail(await saSpec(id)); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  const build = async () => {
    if (!id) return;
    setBusy(true); setError(null);
    try { await saSaveSpec(input, id); await saBuildSpec(id, useAi); void finishTime(); setDetail(await saSpec(id)); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const levelLabel = (lv: number | null) => options.levels.find((l) => l.level === lv)?.label ?? '';

  return (
    <div data-testid="sa-spec-editor">
      <div className="sa-row sa-no-print">
        <button className="sa-link" onClick={onBack}>→ كل الجداول</button>
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()} data-testid="sa-spec-print">طباعة / حفظ PDF</button>
      </div>
      <header className="sa-print-head">
        <span className="sa-logo sa-logo--mark sa-logo--big" aria-hidden="true">{schoolName.trim()[0]}</span>
        <div><div className="sa-school-name">{schoolName}</div><h1 className="sa-h1">جدول المواصفات: {input.title}</h1><div className="sa-muted">المادة: {subject?.name} · عدد الأسئلة: {input.totalItems}</div></div>
      </header>

      <section className="sa-card sa-no-print">
        <div className="sa-grid">
          <label className="sa-field">المادة
            <select value={input.curriculumId} disabled={!!id} onChange={(e) => { const s = options.subjects.find((x) => x.curriculumId === e.target.value)!; setInput({ ...input, curriculumId: s.curriculumId, topics: s.topics.map((t) => ({ objectiveId: t.objectiveId, weight: t.weight })) }); }}>
              {options.subjects.map((s) => <option key={s.curriculumId} value={s.curriculumId}>{s.name}</option>)}
            </select>
          </label>
          <label className="sa-field">عنوان الاختبار<input value={input.title} onChange={(e) => setInput({ ...input, title: e.target.value })} data-testid="sa-spec-title" /></label>
          <label className="sa-field">عدد الأسئلة<input type="number" min={1} max={100} value={input.totalItems} onChange={(e) => setInput({ ...input, totalItems: Number(e.target.value) })} data-testid="sa-spec-total-input" /></label>
        </div>
        <p className="sa-muted">الأوزان نسبية (مثلاً عدد الحصص أو الصفحات لكل موضوع). {options.note} عدد الأسئلة في الخلية = وزن الموضوع × وزن المستوى × عدد الأسئلة.</p>
      </section>

      {preview && (
        <section className="sa-card">
          <h2 className="sa-h2">الجدول</h2>
          <Table p={{ ...preview, topics: preview.topics.map((t) => ({ ...t, title: titleOf(t.objectiveId) })) }} edit={{
            setTopic: (i, w) => setInput({ ...input, topics: input.topics.map((t) => (t.objectiveId === preview.topics[i].objectiveId ? { ...t, weight: w } : t)) }),
            setLevel: (lv, w) => setInput({ ...input, levels: input.levels.map((l) => (l.level === lv ? { ...l, weight: w } : l)) }),
          }} />
          {!!preview.warnings.length && <div className="sa-warn-box sa-no-print" data-testid="sa-spec-availability"><strong>أسئلة المدرسة لا تكفي لكل الخلايا:</strong><ul>{preview.warnings.slice(0, 12).map((w) => <li key={w}>{w}</li>)}</ul></div>}
        </section>
      )}
      {error && <div className="sa-card sa-error" role="alert">{error}</div>}

      <div className="sa-row sa-no-print">
        <button className="sa-btn" disabled={busy} onClick={save} data-testid="sa-spec-save">حفظ الجدول</button>
        {id && (
          <>
            <label className="sa-row"><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> إكمال النقص بأسئلة يصوغها الذكاء الاصطناعي (يراجعها المعلم)</label>
            <button className="sa-btn" disabled={busy} onClick={build} data-testid="sa-spec-build">{busy ? 'جارٍ البناء…' : 'بناء الاختبار من الجدول'}</button>
          </>
        )}
      </div>

      {detail?.spec.build && (
        <section className="sa-card" data-testid="sa-spec-result">
          <h2 className="sa-h2">الاختبار المبني من الجدول</h2>
          <p data-testid="sa-spec-coverage">التغطية: {detail.spec.build.coveragePct}٪ ({detail.spec.build.filled} من {detail.spec.build.total} سؤالاً{detail.spec.build.aiAdded ? `، منها ${detail.spec.build.aiAdded} بصياغة الذكاء الاصطناعي` : ''})</p>
          {!!detail.spec.build.warnings.length && <div className="sa-warn-box" data-testid="sa-spec-warning"><strong>تنبيه التغطية:</strong><ul>{detail.spec.build.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
          <p className="sa-muted sa-no-print">الاختبار محفوظ مسودةً في منشئ الاختبارات باسم «{detail.test?.title}»؛ راجعه وانشره من هناك.</p>
          <ol className="sa-questions">
            {detail.test?.questions.map((q) => (
              <li key={q.id}>
                <div>{q.text} <span className="sa-badge">{levelLabel(q.level)}</span>{q.source === 'ai' && <span className="sa-badge sa-badge--warn sa-no-print">صياغة آلية</span>}</div>
                {!!q.options.length && <ol className="sa-options">{q.options.map((o, k) => <li key={k}>{o}</li>)}</ol>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { errorText, saConfig, saSaveConfig, saStaff, saStatus, type PlanKind, type SaConfig, type SaConfigResponse, type SaSource } from './api';

// The school's Saudi settings: semesters, mark distribution, subjects, early grades, mastery and classification levels, logo.
// Every value is an editable default; the ones without an official source say so. Only the school admin can save.
const CATEGORY_LABEL: Record<string, string> = { math_science: 'نموذج 2', arabic_languages: 'نموذج 3', islamic: 'نموذج 1', social: 'نموذج 4', arts_life: 'نموذج 5', digital: 'نموذج 6', secondary_science: 'نموذج 7', formative: 'المواد ذات التقويم التكويني' };
const copy = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

const STATUS: Record<SaSource['status'], { label: string; warn: boolean }> = {
  official: { label: 'مصدر رسمي', warn: false },
  mixed: { label: 'رسمي جزئياً', warn: true },
  enara: { label: 'قيمة افتراضية من إنارة', warn: true },
  unverified: { label: 'غير موثّق رسمياً', warn: true },
};

// PR 10: the source and edition of each group of values, beside it; «غير موثّق رسمياً» only where the source is not official.
const Source: React.FC<{ s: SaSource; editable: string; id?: string }> = ({ s, editable, id }) => (
  <div className={`sa-source ${s.verified ? '' : 'sa-source--unverified'}`} data-testid={id ? `sa-source-${id}` : undefined} data-status={s.status}>
    <p>
      <span className="sa-badge">{editable}</span>
      <span className={`sa-badge ${STATUS[s.status].warn ? 'sa-badge--warn' : 'sa-badge--ok'}`}>{STATUS[s.status].label}</span>
      {s.note}
    </p>
    {!!s.refs.length && (
      <ul className="sa-refs">
        {s.refs.map((r, i) => (
          <li key={i}>المصدر: {r.url ? <a href={r.url} target="_blank" rel="noreferrer">{r.title}</a> : r.title} — {r.edition}{r.part ? ` — ${r.part}` : ''}</li>
        ))}
      </ul>
    )}
    {s.contradiction && <p className="sa-muted" data-testid={id ? `sa-contradiction-${id}` : undefined}>{s.contradiction.replace(/^تنبيه:\s*/, '')}</p>}
  </div>
);

export const SettingsPage: React.FC = () => {
  const [data, setData] = useState<SaConfigResponse | null>(null);
  const [c, setC] = useState<SaConfig | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [staff, setStaff] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => { saStatus().then((s) => { if (s.features.behaviour && (s.role === 'admin' || s.role === 'enara-admin')) saStaff().then((r) => setStaff(r.staff), () => setStaff(null)); }, () => undefined); }, []);
  useEffect(() => { saConfig().then((d) => { setData(d); setC(copy(d.config)); }, (e) => setMsg({ ok: false, text: errorText(e) })); }, []);
  if (!data || !c) return msg ? <div className="sa-card sa-error">{msg.text}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  const ro = !data.canEdit;
  const set = (f: (x: SaConfig) => void) => setC((prev) => { const n = copy(prev!); f(n); return n; });
  const save = async () => {
    setBusy(true); setMsg(null);
    try { const r = await saSaveConfig(c); setC(copy(r.config)); setMsg({ ok: true, text: 'تم حفظ الإعدادات.' }); } catch (e) { setMsg({ ok: false, text: errorText(e) }); } finally { setBusy(false); }
  };
  const onLogo = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > 140_000) { setMsg({ ok: false, text: 'الشعار: صورة PNG أو JPEG حتى 140 كيلوبايت.' }); return; }
    const r = new FileReader(); r.onload = () => set((x) => { x.logoDataUrl = String(r.result); }); r.readAsDataURL(file);
  };
  const num = (v: string) => (v.trim() === '' ? Number.NaN : Number(v));

  return (
    <div className="sa-settings" data-testid="sa-settings">
      <h1 className="sa-h1">إعدادات المدرسة</h1>
      <p className="sa-muted">الدولة: المملكة العربية السعودية. {ro ? 'يعرض هذا القسم الإعدادات فقط؛ يعدّلها مدير المدرسة.' : 'تُطبَّق هذه الإعدادات على أدوات المدرسة كلها.'}</p>

      <section className="sa-card">
        <h2 className="sa-h2">العام الدراسي والفصول الدراسية</h2>
        <Source s={data.sources.semesters} editable={data.sources.editable} id="semesters" />
        <label className="sa-field">العام الدراسي (هجري)
          <input value={c.academicYear} disabled={ro} onChange={(e) => set((x) => { x.academicYear = e.target.value; })} />
        </label>
        {c.semesters.map((s, i) => (
          <label className="sa-field" key={s.key}>الفصل {i + 1}
            <input value={s.name} disabled={ro} onChange={(e) => set((x) => { x.semesters[i].name = e.target.value; })} data-testid={`sa-semester-${i}`} />
          </label>
        ))}
      </section>

      <section className="sa-card">
        <h2 className="sa-h2">توزيع الدرجات ودرجة النجاح</h2>
        <Source s={data.sources.markDistribution} editable={data.sources.editable} id="markDistribution" />
        <Source s={data.sources.passRules} editable={data.sources.editable} id="passRules" />
        <div className="sa-grid">
          <label className="sa-field">درجة النجاح (من 100)
            <input type="number" min={0} max={100} value={Number.isNaN(c.passMark) ? '' : c.passMark} disabled={ro} onChange={(e) => set((x) => { x.passMark = num(e.target.value); })} data-testid="sa-pass-mark" />
          </label>
          <label className="sa-field">النسبة الشرطية من الاختبار التحريري (٪)
            <input type="number" min={0} max={100} value={Number.isNaN(c.conditionalPercent) ? '' : c.conditionalPercent} disabled={ro} onChange={(e) => set((x) => { x.conditionalPercent = num(e.target.value); })} data-testid="sa-conditional" />
          </label>
        </div>
        {c.markDistribution.map((d, di) => {
          const sum = d.components.reduce((n, x) => n + (Number.isFinite(x.weight) ? x.weight : 0), 0);
          return (
            <div className="sa-dist" key={d.category} data-testid={`sa-dist-${d.category}`}>
              <h3 className="sa-h3">{d.label}</h3>
              <table className="sa-table">
                <thead><tr><th>المكوّن</th><th>الدرجة</th></tr></thead>
                <tbody>
                  {d.components.map((x, xi) => (
                    <tr key={x.key}>
                      <td><input value={x.label} disabled={ro} onChange={(e) => set((y) => { y.markDistribution[di].components[xi].label = e.target.value; })} /></td>
                      <td><input type="number" min={0} max={100} value={Number.isNaN(x.weight) ? '' : x.weight} disabled={ro} onChange={(e) => set((y) => { y.markDistribution[di].components[xi].weight = num(e.target.value); })} /></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr><td>المجموع</td><td className={sum === 100 ? '' : 'sa-error'} data-testid={`sa-sum-${d.category}`}>{sum}</td></tr></tfoot>
              </table>
            </div>
          );
        })}
      </section>

      <section className="sa-card">
        <h2 className="sa-h2">المواد وفئة توزيع درجاتها</h2>
        <table className="sa-table">
          <thead><tr><th>المادة</th><th>الفئة</th></tr></thead>
          <tbody>
            {c.subjects.map((s, i) => (
              <tr key={i}>
                <td><input value={s.name} disabled={ro} onChange={(e) => set((x) => { x.subjects[i].name = e.target.value; })} /></td>
                <td>
                  <select value={s.category} disabled={ro} onChange={(e) => set((x) => { x.subjects[i].category = e.target.value as SaConfig['subjects'][number]['category']; })}>
                    {c.markDistribution.map((d) => <option key={d.category} value={d.category}>{d.label || CATEGORY_LABEL[d.category]}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!ro && <button className="sa-btn sa-btn--ghost" onClick={() => set((x) => { x.subjects.push({ name: 'مادة جديدة', category: x.markDistribution.find((d) => d.category === 'social')?.category ?? x.markDistribution[0].category }); })}>إضافة مادة</button>}
      </section>

      <section className="sa-card">
        <h2 className="sa-h2">الصفوف الأولية ومستويات الإتقان</h2>
        <p className="sa-muted">في الصفوف المحددة يُقوَّم الطالب بمستويات الأداء («{c.earlyGrades.masteredLabel}» أو «{c.earlyGrades.notMasteredLabel}»)، عدا الرياضيات واللغة العربية فتقوَّمان بالدرجات.</p>
        <label className="sa-field">الصفوف (أرقام مفصولة بفواصل)
          <input value={c.earlyGrades.grades.join('، ')} disabled={ro} onChange={(e) => set((x) => { x.earlyGrades.grades = e.target.value.split(/[,،\s]+/).filter(Boolean).map(Number); })} />
        </label>
        <Source s={data.sources.primaryMasteryLevels} editable={data.sources.editable} id="primaryMasteryLevels" />
        <table className="sa-table">
          <thead><tr><th>المستوى</th><th>من (٪)</th><th>متقن؟</th></tr></thead>
          <tbody>
            {c.primaryMasteryLevels.map((l, i) => (
              <tr key={l.key}>
                <td><input value={l.label} disabled={ro} onChange={(e) => set((x) => { x.primaryMasteryLevels[i].label = e.target.value; })} /></td>
                <td><input type="number" min={0} max={100} value={Number.isNaN(l.min) ? '' : l.min} disabled={ro} onChange={(e) => set((x) => { x.primaryMasteryLevels[i].min = num(e.target.value); })} /></td>
                <td>{l.mastered ? 'نعم' : 'لا'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="sa-card" data-testid="sa-levels">
        <h2 className="sa-h2">مستويات تصنيف الطلاب في تحليل الاختبارات</h2>
        <Source s={data.sources.classificationLevels} editable={data.sources.editable} id="classificationLevels" />
        <table className="sa-table">
          <thead><tr><th>التقدير</th><th>الرمز</th><th>من (٪)</th><th>الخطة (افتراضي من إنارة)</th></tr></thead>
          <tbody>
            {c.classificationLevels.map((l, i) => (
              <tr key={l.key} data-testid={`sa-level-${l.key}`}>
                <td><input value={l.label} disabled={ro} onChange={(e) => set((x) => { x.classificationLevels[i].label = e.target.value; })} /></td>
                <td>{l.symbol ?? ''}</td>
                <td><input type="number" min={0} max={100} value={Number.isNaN(l.min) ? '' : l.min} disabled={ro} onChange={(e) => set((x) => { x.classificationLevels[i].min = num(e.target.value); })} data-testid={`sa-level-min-${l.key}`} /></td>
                <td>
                  <select value={l.plan} disabled={ro} onChange={(e) => set((x) => { x.classificationLevels[i].plan = e.target.value as PlanKind; })}>
                    {(Object.keys(data.planLabels) as PlanKind[]).map((p) => <option key={p} value={p}>{data.planLabels[p]}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="sa-card" data-testid="sa-secondary-bands">
        <h2 className="sa-h2">تقديرات المرحلة الثانوية</h2>
        <Source s={data.sources.secondaryBands} editable={data.sources.editable} id="secondaryBands" />
        <table className="sa-table">
          <thead><tr><th>التقدير الرسمي</th><th>اسم التقدير في المدرسة</th><th>الرمز</th><th>من (٪)</th></tr></thead>
          <tbody>{c.secondaryBands.map((l, i) => (
            <tr key={l.key}>
              <td>{data.defaults.secondaryBands.find((d) => d.key === l.key)?.label ?? '—'}</td>
              <td><input value={l.label} disabled={ro} onChange={(e) => set((x) => { x.secondaryBands[i].label = e.target.value; })} /></td>
              <td>{l.symbol}</td>
              <td><input type="number" min={0} max={100} value={Number.isNaN(l.min) ? '' : l.min} disabled={ro} onChange={(e) => set((x) => { x.secondaryBands[i].min = num(e.target.value); })} /></td>
            </tr>
          ))}</tbody>
        </table>
      </section>

      <section className="sa-card" data-testid="sa-lesson-template">
        <h2 className="sa-h2">نموذج تحضير الدروس</h2>
        <Source s={data.sources.lessonTemplate} editable={data.sources.editable} id="lessonTemplate" />
        <table className="sa-table">
          <thead><tr><th>الحقل</th><th>المصدر</th><th>إخفاء</th></tr></thead>
          <tbody>
            {c.lessonTemplate.map((f, i) => (
              <tr key={f.key}>
                <td><input value={f.label} disabled={ro} onChange={(e) => set((x) => { x.lessonTemplate[i].label = e.target.value; })} data-testid={`sa-lesson-field-${f.key}`} /></td>
                <td>{data.madrasatiLessonKeys.includes(f.key) ? <span className="sa-badge sa-badge--ok">منصة مدرستي (رسمي)</span> : f.custom ? <span className="sa-muted">أضافته المدرسة</span> : <span className="sa-badge sa-badge--warn">شائع، ليس رسمياً</span>}</td>
                <td><input type="checkbox" checked={f.hidden} disabled={ro} onChange={(e) => set((x) => { x.lessonTemplate[i].hidden = e.target.checked; })} aria-label="إخفاء الحقل" /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!ro && <button className="sa-btn sa-btn--ghost" onClick={() => set((x) => { x.lessonTemplate.push({ key: `custom_${Date.now().toString(36).slice(-8)}`, label: 'حقل جديد', hidden: false, custom: true }); })}>إضافة حقل</button>}
      </section>

      <section className="sa-card" data-testid="sa-behaviour-settings">
        <h2 className="sa-h2">درجة السلوك والموجّهون الطلابيون</h2>
        <Source s={data.sources.behaviour} editable={data.sources.editable} id="behaviour" />
        <div className="sa-grid">
          <label className="sa-field">اسم الجزء الأول<input value={c.behaviour.baseLabel} disabled={ro} onChange={(e) => set((x) => { x.behaviour.baseLabel = e.target.value; })} /></label>
          <label className="sa-field">درجته<input type="number" min={0} max={100} value={c.behaviour.baseMax} disabled={ro} onChange={(e) => set((x) => { x.behaviour.baseMax = num(e.target.value); })} data-testid="sa-beh-base-max" /></label>
          <label className="sa-field">اسم الجزء الثاني<input value={c.behaviour.distinguishedLabel} disabled={ro} onChange={(e) => set((x) => { x.behaviour.distinguishedLabel = e.target.value; })} /></label>
          <label className="sa-field">درجته<input type="number" min={0} max={100} value={c.behaviour.distinguishedMax} disabled={ro} onChange={(e) => set((x) => { x.behaviour.distinguishedMax = num(e.target.value); })} /></label>
          <label className="sa-field">يُخصم لكل ملاحظة تحتاج متابعة<input type="number" min={0} max={20} value={c.behaviour.followUpPoints} disabled={ro} onChange={(e) => set((x) => { x.behaviour.followUpPoints = num(e.target.value); })} /></label>
          <label className="sa-field">يُضاف لكل ملاحظة إيجابية<input type="number" min={0} max={20} value={c.behaviour.positivePoints} disabled={ro} onChange={(e) => set((x) => { x.behaviour.positivePoints = num(e.target.value); })} /></label>
        </div>
        {staff && (
          <div>
            <h3 className="sa-h3">الموجّهون الطلابيون (يرون التقرير الدوري للمدرسة كلها)</h3>
            {staff.map((u) => (
              <label key={u.id} className="sa-row"><input type="checkbox" disabled={ro} checked={c.behaviour.counsellorIds.includes(u.id)} onChange={(e) => set((x) => { x.behaviour.counsellorIds = e.target.checked ? [...x.behaviour.counsellorIds, u.id] : x.behaviour.counsellorIds.filter((i) => i !== u.id); })} data-testid={`sa-counsellor-${u.id}`} /> {u.name}</label>
            ))}
          </div>
        )}
      </section>

      <section className="sa-card" data-testid="sa-portfolio-settings">
        <h2 className="sa-h2">عناصر ملف الإنجاز وأوزانها</h2>
        <Source s={data.sources.portfolioElements} editable={data.sources.editable} id="portfolioElements" />
        <Source s={data.sources.portfolioEvidence} editable={data.sources.editable} id="portfolioEvidence" />
        <table className="sa-table">
          <thead><tr><th>العنصر</th><th>الوزن</th></tr></thead>
          <tbody>{c.portfolioElements.map((e, i) => (
            <tr key={e.key}>
              <td><input value={e.label} disabled={ro} onChange={(ev) => set((x) => { x.portfolioElements[i].label = ev.target.value; })} /></td>
              <td><input type="number" min={0} max={100} value={Number.isNaN(e.weight) ? '' : e.weight} disabled={ro} onChange={(ev) => set((x) => { x.portfolioElements[i].weight = num(ev.target.value); })} /></td>
            </tr>
          ))}</tbody>
          <tfoot><tr><td>المجموع</td><td>{c.portfolioElements.reduce((n, e) => n + (Number.isFinite(e.weight) ? e.weight : 0), 0)}</td></tr></tfoot>
        </table>
      </section>

      <section className="sa-card" data-testid="sa-time-settings">
        <h2 className="sa-h2">الوقت اليدوي لكل مهمة (لحساب الوقت الموفّر)</h2>
        <Source s={data.sources.timeBaselines} editable={data.sources.editable} id="timeBaselines" />
        <table className="sa-table">
          <thead><tr><th>المهمة</th><th>الدقائق يدوياً</th></tr></thead>
          <tbody>{c.timeBaselines.map((b, i) => (
            <tr key={b.task}>
              <td><input value={b.label} disabled={ro} onChange={(e) => set((x) => { x.timeBaselines[i].label = e.target.value; })} /></td>
              <td><input type="number" min={1} max={600} value={Number.isNaN(b.minutes) ? '' : b.minutes} disabled={ro} onChange={(e) => set((x) => { x.timeBaselines[i].minutes = num(e.target.value); })} data-testid={`sa-baseline-${b.task}`} /></td>
            </tr>
          ))}</tbody>
        </table>
      </section>

      <section className="sa-card" data-testid="sa-noor-columns">
        <h2 className="sa-h2">أعمدة ملفات نور ومدرستي (الاستيراد)</h2>
        <Source s={data.sources.noorColumns} editable={data.sources.editable} id="noorColumns" />
      </section>

      <section className="sa-card">
        <h2 className="sa-h2">شعار المدرسة للتقارير المطبوعة</h2>
        {c.logoDataUrl ? <img className="sa-logo sa-logo--big" src={c.logoDataUrl} alt="شعار المدرسة" /> : <p className="sa-muted">لا يوجد شعار؛ يظهر الحرف الأول من اسم المدرسة.</p>}
        {!ro && (
          <div className="sa-row">
            <input type="file" accept="image/png,image/jpeg" onChange={(e) => onLogo(e.target.files?.[0])} />
            {c.logoDataUrl && <button className="sa-btn sa-btn--ghost" onClick={() => set((x) => { delete x.logoDataUrl; })}>إزالة الشعار</button>}
          </div>
        )}
      </section>

      {msg && <div className={`sa-card ${msg.ok ? 'sa-ok' : 'sa-error'}`} role="status" data-testid="sa-settings-msg">{msg.text}</div>}
      {!ro && (
        <div className="sa-row sa-sticky">
          <button className="sa-btn" disabled={busy} onClick={save} data-testid="sa-settings-save">حفظ الإعدادات</button>
          <button className="sa-btn sa-btn--ghost" disabled={busy} onClick={() => setC(copy(data.defaults))}>استعادة القيم الافتراضية</button>
        </div>
      )}
    </div>
  );
};

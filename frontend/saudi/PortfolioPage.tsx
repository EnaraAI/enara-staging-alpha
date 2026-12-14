import React, { useEffect, useState } from 'react';
import { apiUrl, downloadFile, getToken } from '../services/apiService';
import { errorText, saAddPortfolioItem, saDeletePortfolioItem, saPortfolio, saPortfolioTeachers, type Portfolio } from './api';

// The teacher performance file (ملف الإنجاز): the school's elements and weights (secondary source, editable in the settings), the
// evidence (شواهد) ENARA gathered from the teacher's own work, and what the teacher adds (PLC records, initiatives, model lessons,
// with a small PDF or image). It prints as one file organised by element. The school admin reads any teacher's file.
const toB64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => rej(new Error('تعذّرت قراءة الملف')); r.readAsDataURL(f); });

const Thumb: React.FC<{ id: string }> = ({ id }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    fetch(apiUrl(`/api/sa/portfolio/items/${encodeURIComponent(id)}/file`), { headers: { Authorization: `Bearer ${getToken() ?? ''}` } })
      .then((r) => (r.ok ? r.blob() : null)).then((b) => { if (b) { u = URL.createObjectURL(b); setUrl(u); } }).catch(() => undefined);
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [id]);
  return url ? <img className="sa-evidence-img" src={url} alt="" /> : null;
};

const AddItem: React.FC<{ element: string; onAdded: () => void }> = ({ element, onAdded }) => {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<{ title: string; note: string; date: string; file: File | null }>({ title: '', note: '', date: new Date().toISOString().slice(0, 10), file: null });
  const [error, setError] = useState<string | null>(null);
  if (!open) return <button className="sa-link sa-no-print" onClick={() => setOpen(true)} data-testid={`sa-pf-add-${element}`}>+ إضافة شاهد</button>;
  const save = async () => {
    setError(null);
    try {
      if (f.file && f.file.size > 600_000) throw new Error('الملف: حتى 600 كيلوبايت');
      await saAddPortfolioItem({ element, title: f.title, note: f.note, date: f.date, ...(f.file ? { file: { name: f.file.name, mime: f.file.type, data: await toB64(f.file) } } : {}) });
      setOpen(false); setF({ title: '', note: '', date: f.date, file: null }); onAdded();
    } catch (e) { setError(errorText(e)); }
  };
  return (
    <div className="sa-plan-edit sa-no-print">
      <div className="sa-grid">
        <label className="sa-field">العنوان<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} data-testid={`sa-pf-title-${element}`} /></label>
        <label className="sa-field">التاريخ<input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        <label className="sa-field">ملف (PDF أو صورة، 600 كيلوبايت)<input type="file" accept="application/pdf,image/png,image/jpeg" onChange={(e) => setF({ ...f, file: e.target.files?.[0] ?? null })} data-testid={`sa-pf-file-${element}`} /></label>
      </div>
      <label className="sa-field">وصف مختصر<textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      {error && <p className="sa-error">{error}</p>}
      <div className="sa-row"><button className="sa-btn" onClick={save} data-testid={`sa-pf-save-${element}`}>حفظ الشاهد</button><button className="sa-btn sa-btn--ghost" onClick={() => setOpen(false)}>إلغاء</button></div>
    </div>
  );
};

export const PortfolioPage: React.FC<{ school: { name: string; logoDataUrl: string | null }; isAdmin: boolean }> = ({ school, isAdmin }) => {
  const [teacherId, setTeacherId] = useState('');
  const [teachers, setTeachers] = useState<{ id: string; name: string }[]>([]);
  const [p, setP] = useState<Portfolio | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => saPortfolio(teacherId || undefined).then((r) => { setP(r); setError(null); }, (e) => setError(errorText(e)));
  useEffect(() => { if (isAdmin) saPortfolioTeachers().then((r) => setTeachers(r.teachers), () => undefined); }, [isAdmin]);
  useEffect(() => { void load(); }, [teacherId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  const total = p.elements.reduce((n, e) => n + e.auto.length + e.items.length, 0);
  return (
    <div className="sa-report" data-testid="sa-portfolio">
      <div className="sa-row sa-no-print">
        {isAdmin && <label className="sa-field sa-inline">المعلم<select value={teacherId} onChange={(e) => setTeacherId(e.target.value)} data-testid="sa-pf-teacher"><option value="">ملفي</option>{teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()} data-testid="sa-pf-print">طباعة / حفظ PDF</button>
      </div>
      <header className="sa-print-head" data-tour="sa-portfolio-head">
        {school.logoDataUrl ? <img className="sa-logo sa-logo--big" src={school.logoDataUrl} alt="شعار المدرسة" /> : <span className="sa-logo sa-logo--mark sa-logo--big" aria-hidden="true">{school.name.trim()[0]}</span>}
        <div><div className="sa-school-name">{school.name}</div><h1 className="sa-h1">ملف الإنجاز: {p.teacher.name}</h1><div className="sa-muted">الفترة من {p.period.from} إلى {p.period.to} · {total} شاهداً</div></div>
      </header>
      <p className="sa-source"><span className="sa-badge">قابلة للتعديل من المدرسة</span><span className="sa-badge sa-badge--ok">مصدر رسمي: الدليل الإرشادي لإدارة الأداء الوظيفي، الإصدار الثاني 2026م</span>{p.note}</p>
      <p className="sa-source sa-source--unverified"><span className="sa-badge sa-badge--warn">الشواهد: غير موثّقة رسمياً</span>{p.evidenceNote}</p>
      <section className="sa-card sa-no-print">
        <table className="sa-table"><thead><tr><th>#</th><th>العنصر</th><th>الوزن</th><th>الشواهد</th></tr></thead>
          <tbody>{p.elements.map((e) => <tr key={e.key}><td>{e.number}</td><td>{e.label}</td><td>{e.weight}</td><td data-testid={`sa-pf-count-${e.key}`}>{e.auto.length + e.items.length}</td></tr>)}</tbody></table>
      </section>
      {p.elements.map((e) => (
        <section className="sa-card sa-pf-element" key={e.key} data-testid={`sa-pf-${e.key}`}>
          <h2 className="sa-h2">{e.number}. {e.label} <span className="sa-muted">(الوزن {e.weight})</span></h2>
          {!!e.auto.length && (
            <>
              <h3 className="sa-h3">شواهد من عمل المعلم في إنارة</h3>
              <ul>{e.auto.map((x, i) => <li key={i}>{x.title}{x.date ? ` · ${x.date}` : ''}{x.detail ? <span className="sa-muted"> · {x.detail}</span> : null}</li>)}</ul>
            </>
          )}
          {!!e.items.length && (
            <>
              <h3 className="sa-h3">شواهد أضافها المعلم</h3>
              <ul>{e.items.map((x) => (
                <li key={x.id}>
                  <strong>{x.title}</strong> · {x.date}{x.note ? <div className="sa-muted">{x.note}</div> : null}
                  {x.file && (x.file.mime.startsWith('image/') ? <Thumb id={x.id} /> : <div><button className="sa-link" onClick={() => downloadFile(`/api/sa/portfolio/items/${encodeURIComponent(x.id)}/file`, 'evidence.pdf')}>📎 {x.file.name}</button></div>)}
                  {!p.readOnly && <button className="sa-link sa-no-print" onClick={() => saDeletePortfolioItem(x.id).then(load, (er) => setError(errorText(er)))}>حذف</button>}
                </li>
              ))}</ul>
            </>
          )}
          {!e.auto.length && !e.items.length && <p className="sa-muted">لا توجد شواهد بعد.</p>}
          {!p.readOnly && <AddItem element={e.key} onAdded={load} />}
        </section>
      ))}
      {error && <div className="sa-card sa-error">{error}</div>}
      <footer className="sa-print-foot">توقيع المعلم: ____________ · توقيع قائد المدرسة: ____________</footer>
    </div>
  );
};

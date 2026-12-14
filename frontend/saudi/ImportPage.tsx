import React, { useEffect, useState } from 'react';
import { downloadFile } from '../services/apiService';
import { errorText, saConfig, saImportConfirm, saImportPreview, saImports, type ImportPreview, type ImportRequest, type ImportSource, type ImportSummary, type SaConfig } from './api';
import { useTaskTimer } from './timer';

// Noor / Madrasati import: choose the file -> check each column -> dry run (matched / not matched / why) -> import -> export back.
// The export headers of Noor and Madrasati could not be verified, so every column is shown with the field we guessed, and the
// teacher can change it. A national id column is used only while the file is read and is never saved.
const SOURCE_LABEL: Record<ImportSource, string> = { noor: 'نور', madrasati: 'مدرستي' };
const STATUS_LABEL: Record<string, string> = { imported: 'سيُستورد', unchanged: 'بلا تغيير', unmatched: 'لم يُطابق', skipped: 'لن يُستورد' };
const MATCH_LABEL: Record<string, string> = { school_number: 'رقم الطالب', name_class: 'الاسم والفصل', name: 'الاسم' };

const toBase64 = (f: File) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => reject(new Error('تعذّرت قراءة الملف')); r.readAsDataURL(f); });

export const ImportPage: React.FC = () => {
  const [config, setConfig] = useState<SaConfig | null>(null);
  const [source, setSource] = useState<ImportSource>('noor');
  const [subject, setSubject] = useState('');
  const [semester, setSemester] = useState('');
  const [file, setFile] = useState<{ name: string; data: string } | null>(null);
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ importId: string; counts: ImportSummary['counts'] } | null>(null);
  const [history, setHistory] = useState<ImportSummary[]>([]);
  const finishTime = useTaskTimer('import');

  const loadHistory = () => saImports().then((r) => setHistory(r.imports), () => undefined);
  useEffect(() => {
    saConfig().then((r) => { setConfig(r.config); setSubject(r.config.subjects[0]?.name ?? ''); setSemester(r.config.semesters[0]?.name ?? ''); }, (e) => setError(errorText(e)));
    loadHistory();
  }, []);

  const request = (m = mapping): ImportRequest | null => (file && subject && semester ? { source, subject, semester, file: file.data, fileName: file.name, ...(Object.keys(m).length ? { mapping: m } : {}) } : null);
  const runPreview = async (m = mapping) => {
    const r = request(m); if (!r) return;
    setBusy(true); setError(null); setDone(null);
    try { setPreview(await saImportPreview(r)); } catch (e) { setPreview(null); setError(errorText(e)); } finally { setBusy(false); }
  };
  useEffect(() => { void runPreview({}); setMapping({}); }, [file, source, subject, semester]); // eslint-disable-line react-hooks/exhaustive-deps

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 700_000) { setError('حجم الملف أكبر من 700 كيلوبايت؛ قسّمه إلى ملفات أصغر'); return; }
    try { setFile({ name: f.name, data: await toBase64(f) }); } catch (e) { setError(errorText(e)); }
  };
  const setColumn = (index: number, field: string) => { const m = { ...mapping, [index]: field }; setMapping(m); void runPreview(m); };
  const confirm = async () => {
    const r = request(); if (!r) return;
    setBusy(true); setError(null);
    try { setDone(await saImportConfirm(r)); void finishTime(); setPreview(null); setFile(null); loadHistory(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const label = (key: string) => preview?.fields.find((f) => f.key === key)?.label ?? key;

  return (
    <div data-testid="sa-import">
      <h1 className="sa-h1" data-tour="sa-import-intro">استيراد ملفات نور ومدرستي</h1>
      <p className="sa-muted">ارفع ملف Excel (.xlsx) أو CSV كما صدّرته من نور أو مدرستي. تُحفظ الدرجات في سجل الدرجات بوصفها درجات خارجية، ولا يُحفظ رقم الهوية أبداً.</p>

      <section className="sa-card">
        <div className="sa-grid">
          <label className="sa-field">مصدر الملف
            <select value={source} onChange={(e) => setSource(e.target.value as ImportSource)} data-testid="sa-import-source">
              {(Object.keys(SOURCE_LABEL) as ImportSource[]).map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
            </select>
          </label>
          <label className="sa-field">المادة
            <select value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="sa-import-subject">
              {config?.subjects.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
            </select>
          </label>
          <label className="sa-field">الفصل الدراسي
            <select value={semester} onChange={(e) => setSemester(e.target.value)}>
              {config?.semesters.map((s) => <option key={s.key} value={s.name}>{s.name}</option>)}
            </select>
          </label>
          <label className="sa-field">الملف
            <input type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={(e) => onFile(e.target.files?.[0])} data-testid="sa-import-file" />
          </label>
        </div>
      </section>

      {error && <div className="sa-card sa-error" role="alert" data-testid="sa-import-error">{error}</div>}
      {busy && <div className="sa-muted" aria-busy="true">جارٍ المعالجة…</div>}

      {preview && (
        <>
          <section className="sa-card" data-testid="sa-import-mapping">
            <h2 className="sa-h2">1. ربط الأعمدة</h2>
            <p className="sa-muted">الورقة: {preview.sheet}. تأكد من الحقل المقابل لكل عمود، أو اختر «لا يُستورد».</p>
            <table className="sa-table">
              <thead><tr><th>العمود في الملف</th><th>الحقل في إنارة</th></tr></thead>
              <tbody>
                {preview.columns.map((c) => (
                  <tr key={c.index}>
                    <td>{c.header || `عمود ${c.index + 1}`}</td>
                    <td>
                      <select value={c.field} onChange={(e) => setColumn(c.index, e.target.value)} data-testid={`sa-map-${c.index}`}>
                        <option value="">لا يُستورد</option>
                        {preview.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </select>
                      {c.field === 'nationalId' && <span className="sa-badge sa-badge--warn">يُستخدم أثناء القراءة فقط ولا يُحفظ</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.mappingProblems.map((p) => <p key={p} className="sa-error">{p}</p>)}
          </section>

          <section className="sa-card" data-testid="sa-import-preview">
            <h2 className="sa-h2">2. المعاينة (تشغيل تجريبي، لم يُحفظ شيء)</h2>
            <div className="sa-row sa-stats">
              <span className="sa-stat" data-testid="sa-count-matched">طابق: {preview.counts.matched}</span>
              <span className="sa-stat sa-stat--warn" data-testid="sa-count-unmatched">لم يطابق: {preview.counts.unmatched}</span>
              <span className="sa-stat">لن يُستورد: {preview.counts.skipped}</span>
            </div>
            {!preview.ledgerOn && <p className="sa-error">سجل الدرجات غير مفعّل في هذا الموقع؛ لا يمكن الحفظ.</p>}
            <div className="sa-scroll">
              <table className="sa-table">
                <thead><tr><th>الصف في الملف</th><th>الاسم في الملف</th><th>الطالب في إنارة</th><th>طريقة المطابقة</th><th>الحالة</th><th>السبب</th><th>القيم</th></tr></thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.row} className={r.status === 'imported' ? '' : 'sa-row--warn'} data-testid={`sa-preview-row-${r.status}`}>
                      <td>{r.row}</td><td>{r.fileName ?? '—'}</td><td>{r.studentName ? `${r.studentName}${r.className ? ` (${r.className})` : ''}` : '—'}</td>
                      <td>{r.matchedBy ? MATCH_LABEL[r.matchedBy] : '—'}</td><td>{STATUS_LABEL[r.status]}</td><td>{r.reason ?? ''}</td>
                      <td>{Object.entries(r.values).map(([k, v]) => `${label(k)}: ${v}`).join('، ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="sa-row">
              <button className="sa-btn" disabled={busy || !preview.counts.matched || !!preview.mappingProblems.length || !preview.ledgerOn} onClick={confirm} data-testid="sa-import-confirm">3. استيراد {preview.counts.matched} طالباً</button>
            </div>
          </section>
        </>
      )}

      {done && (
        <section className="sa-card sa-ok" data-testid="sa-import-done">
          تم الاستيراد: {done.counts.matched} طالباً، {done.counts.ledgerEntries} درجة جديدة أو معدّلة في سجل الدرجات، {done.counts.unchanged} بلا تغيير.
          <div className="sa-row"><button className="sa-btn sa-btn--ghost" onClick={() => downloadFile(`/api/sa/import/${encodeURIComponent(done.importId)}/export`, 'export.xlsx')} data-testid="sa-import-export">تصدير إلى Excel بنفس الأعمدة</button></div>
        </section>
      )}

      <section className="sa-card">
        <h2 className="sa-h2">عمليات الاستيراد السابقة</h2>
        {!history.length ? <p className="sa-muted">لا توجد عمليات استيراد بعد.</p> : (
          <table className="sa-table" data-testid="sa-import-history">
            <thead><tr><th>التاريخ</th><th>المصدر</th><th>المادة</th><th>الفصل الدراسي</th><th>طابق</th><th>لم يطابق</th><th></th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.createdAt).toLocaleDateString('ar-SA-u-ca-gregory')}</td><td>{SOURCE_LABEL[h.source]}</td><td>{h.subject}</td><td>{h.semester}</td>
                  <td>{h.counts?.matched ?? 0}</td><td>{h.counts?.unmatched ?? 0}</td>
                  <td><button className="sa-link" onClick={() => downloadFile(`/api/sa/import/${encodeURIComponent(h.id)}/export`, 'export.xlsx')}>تصدير</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
};

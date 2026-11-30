import React, { useEffect, useState } from 'react';
import { apiUrl } from '../services/apiService';
import { errorText, saParentReport, saParentStudents, saShareReport, type ParentReportData } from './api';
import { useTaskTimer } from './timer';
import './saudi.css';

// A learner's report for their parents (Saudi pack PR 5). The teacher's screen (/sa/parents/<learner>) and the parent's link
// (/sa/r/<token>, no sign-in) show the same report. "إرسال عبر واتساب" opens WhatsApp with a short formal message and a signed,
// expiring link to the report; ENARA sends nothing, and the teacher sees and can change the text before sending.
export const ReportView: React.FC<{ r: ParentReportData }> = ({ r }) => (
  <div className="sa-report" data-testid="sa-parent-report">
    <header className="sa-print-head">
      {r.school.logoDataUrl ? <img className="sa-logo sa-logo--big" src={r.school.logoDataUrl} alt="شعار المدرسة" /> : <span className="sa-logo sa-logo--mark sa-logo--big" aria-hidden="true">{r.school.name.trim()[0]}</span>}
      <div>
        <div className="sa-school-name">{r.school.name}</div>
        <h1 className="sa-h1">تقرير مستوى الطالب: {r.student.name}</h1>
        <div className="sa-muted">{r.student.className || r.student.grade} · الفترة من {r.period.from} إلى {r.period.to}</div>
      </div>
    </header>
    <section className="sa-card" data-testid="sa-pr-strengths">
      <h2 className="sa-h2">نقاط القوة</h2>
      {r.strengths.length ? <ul>{r.strengths.map((x) => <li key={x.objectiveId}>{x.title} ({x.pct}٪)</li>)}</ul> : <p className="sa-muted">ستظهر نقاط القوة بعد إعلان مزيد من النتائج.</p>}
    </section>
    <section className="sa-card" data-testid="sa-pr-support">
      <h2 className="sa-h2">مهارات تحتاج إلى دعم</h2>
      {r.support.length ? <ul>{r.support.map((x) => <li key={x.objectiveId}>{x.title}{x.pct !== null ? ` (${x.pct}٪)` : ''}{x.fromPlan ? ' · ضمن خطة المعلم' : ''}</li>)}</ul> : <p className="sa-muted">لا توجد مهارات تحتاج إلى دعم حالياً.</p>}
    </section>
    {!!r.recommendations.length && (
      <section className="sa-card" data-testid="sa-pr-home">
        <h2 className="sa-h2">توصيات للمتابعة في المنزل</h2>
        <ol>{r.recommendations.map((x, i) => <li key={i}><strong>{x.do}</strong><div className="sa-muted">{x.why}</div><div>يمكنكم أن تقولوا: «{x.say}»</div></li>)}</ol>
      </section>
    )}
    {!!r.results.length && (
      <section className="sa-card">
        <h2 className="sa-h2">نتائج الاختبارات المعلنة</h2>
        <table className="sa-table"><thead><tr><th>الاختبار</th><th>المادة</th><th>الدرجة</th><th>المستوى</th></tr></thead>
          <tbody>{r.results.map((x, i) => <tr key={i}><td>{x.title}</td><td>{x.subject}</td><td>{x.score ?? '—'}٪</td><td>{x.level ?? '—'}</td></tr>)}</tbody></table>
      </section>
    )}
    {r.attendance && (
      <section className="sa-card" data-testid="sa-pr-attendance">
        <h2 className="sa-h2">الحضور والغياب</h2>
        <p>أيام الدراسة: {r.attendance.days} · حضور: {r.attendance.present} · غياب: {r.attendance.absent} · تأخر: {r.attendance.late} · غياب بعذر: {r.attendance.excused}</p>
      </section>
    )}
    {r.behaviour && (
      <section className="sa-card" data-testid="sa-pr-behaviour">
        <h2 className="sa-h2">السلوك والمواظبة</h2>
        <p>ملاحظات إيجابية: {String(r.behaviour.positive ?? 0)} · ملاحظات تحتاج متابعة: {String(r.behaviour.followUp ?? 0)}{r.behaviour.mark !== undefined && r.behaviour.mark !== null ? ` · درجة السلوك: ${String(r.behaviour.mark)} من ${String(r.behaviour.max ?? 100)}` : ''}</p>
        {Array.isArray(r.behaviour.highlights) && !!(r.behaviour.highlights as string[]).length && <ul>{(r.behaviour.highlights as string[]).map((h, i) => <li key={i}>{h}</li>)}</ul>}
      </section>
    )}
    <footer className="sa-print-foot">أُعدّ هذا التقرير في منصة إنارة لمتابعة ولي الأمر. للاستفسار يُرجى التواصل مع المدرسة.</footer>
  </div>
);

export const ParentStudentList: React.FC<{ onOpen: (id: string) => void }> = ({ onOpen }) => {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof saParentStudents>>['students'] | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saParentStudents().then((r) => setRows(r.students), (e) => setError(errorText(e))); }, []);
  const shown = (rows ?? []).filter((s) => !q || s.name.includes(q) || s.className.includes(q));
  return (
    <div data-testid="sa-parent-list">
      <h1 className="sa-h1">تقارير أولياء الأمور</h1>
      {error && <div className="sa-card sa-error">{error}</div>}
      <input className="sa-search" placeholder="ابحث باسم الطالب أو الفصل" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="sa-card">
        <table className="sa-table"><thead><tr><th>الطالب</th><th>الفصل</th><th></th></tr></thead>
          <tbody>{shown.map((s) => <tr key={s.id}><td>{s.name}</td><td>{s.className}</td><td><button className="sa-btn sa-btn--ghost" onClick={() => onOpen(s.id)} data-testid={`sa-open-report-${s.id}`}>التقرير</button></td></tr>)}</tbody></table>
      </div>
    </div>
  );
};

export const ParentReportStaff: React.FC<{ studentId: string; onBack: () => void }> = ({ studentId, onBack }) => {
  const [d, setD] = useState<Awaited<ReturnType<typeof saParentReport>> | null>(null);
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState<{ url: string; whatsapp: string; hasPhone: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const finishTime = useTaskTimer('parent_report', studentId);
  useEffect(() => { saParentReport(studentId).then((r) => { setD(r); setMessage(r.share.message); }, (e) => setError(errorText(e))); }, [studentId]);
  if (!d) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  const share = async () => {
    setBusy(true); setError(null);
    // Opened first, in the click, so the browser does not block it; filled once the link exists.
    const w = window.open('', '_blank');
    try {
      const s = await saShareReport(studentId, message);
      setSent(s); void finishTime();
      if (w) w.location.href = s.whatsapp; else window.location.href = s.whatsapp;
    } catch (e) { w?.close(); setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div>
      <div className="sa-row sa-no-print">
        <button className="sa-link" onClick={onBack}>→ كل الطلاب</button>
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()} data-testid="sa-pr-print">طباعة / حفظ PDF</button>
      </div>
      <ReportView r={d.report} />
      <section className="sa-card sa-no-print" data-testid="sa-pr-share">
        <h2 className="sa-h2">إرسال التقرير لولي الأمر عبر واتساب</h2>
        <p className="sa-muted">راجع الرسالة وعدّلها قبل الإرسال؛ يُستبدل {'{link}'} برابط التقرير، ويبقى الرابط صالحاً {d.share.days} يوماً. لا تُرسل إنارة شيئاً بنفسها: يفتح واتساب على جهازك وترسل أنت.{d.share.hasPhone ? '' : ' لا يوجد رقم واتساب لولي الأمر في بياناته، فسيفتح واتساب دون رقم لتختار المحادثة.'}</p>
        <textarea rows={8} value={message} onChange={(e) => setMessage(e.target.value)} data-testid="sa-pr-message" />
        <div className="sa-row"><button className="sa-btn sa-btn--wa" disabled={busy || !message.trim()} onClick={share} data-testid="sa-pr-whatsapp">إرسال عبر واتساب</button></div>
        {sent && <p className="sa-ok sa-card" data-testid="sa-pr-shared">أُنشئ رابط التقرير: <a href={sent.url} target="_blank" rel="noreferrer">{sent.url}</a></p>}
        {error && <p className="sa-error">{error}</p>}
      </section>
    </div>
  );
};

/** The parent's page at /sa/r/<token>: no sign-in; the link itself is the permission (signed, expiring, revocable). */
export const PublicParentReport: React.FC<{ token: string }> = ({ token }) => {
  const [r, setR] = useState<ParentReportData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch(apiUrl(`/api/sa-public/report/${encodeURIComponent(token)}`)).then(async (res) => { if (!res.ok) throw new Error(String(res.status)); setR((await res.json()).report); }).catch(() => setFailed(true));
    document.title = 'تقرير الطالب';
  }, [token]);
  return (
    <div className="sa-app" dir="rtl" lang="ar">
      <main className="sa-main">
        {failed && <div className="sa-card" data-testid="sa-pr-expired">انتهت صلاحية هذا الرابط أو أنه غير صحيح. يُرجى طلب رابط جديد من المدرسة.</div>}
        {!r && !failed && <div className="sa-muted">جارٍ التحميل…</div>}
        {r && <><div className="sa-row sa-no-print"><button className="sa-btn sa-btn--ghost" onClick={() => window.print()}>طباعة / حفظ PDF</button></div><ReportView r={r} /></>}
      </main>
    </div>
  );
};

export default PublicParentReport;

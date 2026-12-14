import React, { useEffect, useState } from 'react';
import { downloadFile } from '../services/apiService';
import { errorText, saAnswerSurvey, saTimeDashboard, saTimeSurvey, type TimeDashboard } from './api';

// Time saved (Saudi pack PR 8): the manual-time estimates (the school's, labelled as estimates) against the time spent in ENARA on
// finished tasks; the monthly one-question survey; the school dashboard with a CSV and a printable case-study export.
const hm = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} س ${min % 60} د` : `${min} د`);

export const TimePage: React.FC<{ school: { name: string; logoDataUrl: string | null } }> = ({ school }) => {
  const [month, setMonth] = useState('all');
  const [d, setD] = useState<TimeDashboard | null>(null);
  const [survey, setSurvey] = useState<Awaited<ReturnType<typeof saTimeSurvey>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { saTimeDashboard(month).then(setD, (e) => setError(errorText(e))); }, [month]);
  useEffect(() => { saTimeSurvey().then(setSurvey, () => setSurvey(null)); }, []);
  const answer = async (key: string) => { try { await saAnswerSurvey(key); setSurvey(await saTimeSurvey()); setD(await saTimeDashboard(month)); } catch (e) { setError(errorText(e)); } };
  if (!d) return error ? <div className="sa-card sa-error">{error}</div> : <div className="sa-muted">جارٍ التحميل…</div>;
  const months = Array.from({ length: 6 }, (_, i) => { const x = new Date(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() - i); return x.toISOString().slice(0, 7); });
  return (
    <div className="sa-report" data-testid="sa-time">
      {survey?.due && (
        <section className="sa-card sa-no-print sa-survey" data-testid="sa-time-survey">
          <h2 className="sa-h2">{survey.question}</h2>
          <div className="sa-row">{survey.options.map((o) => <button key={o.key} className="sa-chip" onClick={() => answer(o.key)} data-testid={`sa-survey-${o.key}`}>{o.label}</button>)}</div>
          <p className="sa-muted">سؤال واحد كل شهر، يساعد المدرسة على قياس أثر إنارة.</p>
        </section>
      )}
      <div className="sa-row sa-no-print">
        <label className="sa-field sa-inline">الشهر<select value={month} onChange={(e) => setMonth(e.target.value)}><option value="all">كل الأشهر</option>{months.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
        <button className="sa-btn sa-btn--ghost" onClick={() => window.print()} data-testid="sa-time-print">طباعة دراسة الحالة / PDF</button>
        {d.wholeSchool && <button className="sa-btn sa-btn--ghost" onClick={() => downloadFile(`/api/sa/time/export.csv?month=${encodeURIComponent(month)}`, 'time-saved.csv')} data-testid="sa-time-csv">تصدير CSV</button>}
      </div>
      <header className="sa-print-head">
        {school.logoDataUrl ? <img className="sa-logo sa-logo--big" src={school.logoDataUrl} alt="شعار المدرسة" /> : <span className="sa-logo sa-logo--mark sa-logo--big" aria-hidden="true">{school.name.trim()[0]}</span>}
        <div><div className="sa-school-name">{school.name}</div><h1 className="sa-h1">الوقت الموفّر بإنارة{d.wholeSchool ? ': دراسة حالة للمدرسة' : ': وقتي'}</h1><div className="sa-muted">{d.month === 'all' ? 'كل الأشهر' : `شهر ${d.month}`}</div></div>
      </header>
      <section className="sa-card sa-summary" data-tour="sa-time-kpis">
        <div className="sa-kpi"><span>مهام منجزة في إنارة</span><strong data-testid="sa-time-done">{d.totals.done}</strong></div>
        <div className="sa-kpi"><span>الوقت في إنارة</span><strong>{hm(d.totals.minutesInEnara)}</strong></div>
        <div className="sa-kpi"><span>الوقت الموفّر (تقدير)</span><strong data-testid="sa-time-saved">{hm(d.totals.savedMinutes)}</strong></div>
        <div className="sa-kpi"><span>إجابات الاستبانة الشهرية</span><strong>{d.survey.answers}{d.survey.averageHoursPerWeek !== null ? ` · ${d.survey.averageHoursPerWeek} س/أسبوع` : ''}</strong></div>
      </section>
      <p className="sa-source"><span className="sa-badge">قابلة للتعديل من المدرسة</span><span className="sa-badge sa-badge--warn">تقديرات</span>{d.note} يُحسب الوقت في إنارة من فتح المهمة حتى حفظها أو اعتمادها، بحد أقصى {d.cap} دقيقة للمهمة.</p>
      <section className="sa-card">
        <h2 className="sa-h2">حسب المهمة</h2>
        <table className="sa-table" data-testid="sa-time-tasks"><thead><tr><th>المهمة</th><th>الوقت اليدوي التقديري</th><th>المنجز</th><th>متوسط الوقت في إنارة</th><th>الموفّر</th></tr></thead>
          <tbody>{d.tasks.map((t) => <tr key={t.task}><td>{t.label}</td><td>{t.baseline} د</td><td>{t.done}</td><td>{t.averageMinutes === null ? '—' : `${t.averageMinutes} د`}</td><td>{hm(t.savedMinutes)}</td></tr>)}</tbody></table>
      </section>
      {d.wholeSchool && (
        <section className="sa-card">
          <h2 className="sa-h2">حسب المعلم</h2>
          <table className="sa-table"><thead><tr><th>المعلم</th><th>المهام</th><th>الوقت في إنارة</th><th>الموفّر</th></tr></thead>
            <tbody>{d.teachers.map((t) => <tr key={t.id}><td>{t.name}</td><td>{t.done}</td><td>{hm(t.minutesInEnara)}</td><td>{hm(t.savedMinutes)}</td></tr>)}</tbody></table>
        </section>
      )}
      <section className="sa-card">
        <h2 className="sa-h2">{d.survey.question}</h2>
        <table className="sa-table"><tbody>{d.survey.byOption.map((o) => <tr key={o.key}><td>{o.label}</td><td>{o.count}</td></tr>)}</tbody></table>
      </section>
      {error && <div className="sa-card sa-error">{error}</div>}
      <footer className="sa-print-foot">أُعدّ في منصة إنارة. الأوقات اليدوية تقديرات تعدّلها المدرسة، والوقت في إنارة مقيس من استخدام المعلمين.</footer>
    </div>
  );
};

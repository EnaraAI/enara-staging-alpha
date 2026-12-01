import React, { useEffect, useState } from 'react';
import { saStatus, type SaFeature, type SaStatus } from './api';
import { SettingsPage } from './SettingsPage';
import { ImportPage } from './ImportPage';
import { AnalysisList, AnalysisReport } from './AnalysisPage';
import { SpecEditor, SpecList } from './SpecPage';
import { LessonEditor, LessonList } from './LessonsPage';
import { ParentReportStaff, ParentStudentList } from './ParentReport';
import { BehaviourPage } from './BehaviourPage';
import { PortfolioPage } from './PortfolioPage';
import { TimePage } from './TimePage';
import { CurriculumPage } from './CurriculumPage';
import { NafsPage } from './NafsPage';
import { setTimeTracking } from './timer';
import './saudi.css';

// Saudi pack (docs/saudi/SAUDI_PACK.md): the school's Saudi tools at /sa, in Arabic, right to left. Staff of a school with the pack
// on (LMS_SA_PACK_SCHOOLS) see the tabs of the features switched on for their school; everyone else sees that it is not available.
// Paths: /sa/settings (the pack settings), /sa/import (Noor / Madrasati files), /sa/analysis[/<test id>] (analysis and plans),
// /sa/spec[/new | /<spec id>] (tables of specifications).
export type SaRoute = { tab: 'settings' | 'import' | 'analysis' | 'spec' | 'lessons' | 'parents' | 'behaviour' | 'portfolio' | 'time' | 'curriculum' | 'nafs'; id?: string };
const TABS: { tab: SaRoute['tab']; label: string; feature: SaFeature }[] = [
  { tab: 'analysis', label: 'تحليل الاختبارات والخطط', feature: 'analysis' },
  { tab: 'spec', label: 'جدول المواصفات', feature: 'spec' },
  { tab: 'lessons', label: 'تحضير الدروس', feature: 'lessons' },
  { tab: 'parents', label: 'تقارير أولياء الأمور', feature: 'parents' },
  { tab: 'behaviour', label: 'السلوك والمواظبة', feature: 'behaviour' },
  { tab: 'portfolio', label: 'ملف الإنجاز', feature: 'portfolio' },
  { tab: 'curriculum', label: 'بنية المنهج', feature: 'curriculum' },
  { tab: 'nafs', label: 'التدريب على نمط نافس', feature: 'nafs' },
  { tab: 'time', label: 'الوقت الموفّر', feature: 'timesaved' },
  { tab: 'import', label: 'استيراد نور ومدرستي', feature: 'import' },
  { tab: 'settings', label: 'إعدادات المدرسة', feature: 'pack' },
];

export function parseSaPath(pathname: string): SaRoute {
  const [, , tab, id] = pathname.replace(/\/+$/, '').split('/');
  const known = ['settings', 'import', 'analysis', 'spec', 'lessons', 'parents', 'behaviour', 'portfolio', 'time', 'curriculum', 'nafs'];
  return { tab: (known.includes(tab) ? tab : 'settings') as SaRoute['tab'], ...(id ? { id: decodeURIComponent(id) } : {}) };
}
export const onSaudiPath = () => /^\/sa(\/|$)/.test(window.location.pathname);

export const SaudiApp: React.FC<{ userName: string; onSignOut: () => void }> = ({ userName, onSignOut }) => {
  const [status, setStatus] = useState<SaStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [route, setRoute] = useState<SaRoute>(() => parseSaPath(window.location.pathname));

  useEffect(() => { saStatus().then((s) => { setTimeTracking(s.features.timesaved && (s.role === 'teacher' || s.role === 'admin')); setStatus(s); }, () => setFailed(true)); }, []);
  useEffect(() => {
    const onPop = () => setRoute(parseSaPath(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => { document.title = status ? `${status.school.name} · إنارة` : 'إنارة'; }, [status]);

  const go = (r: SaRoute) => {
    const path = `/sa/${r.tab}${r.id ? `/${encodeURIComponent(r.id)}` : ''}`;
    window.history.pushState({}, '', path);
    setRoute(r);
  };
  const tabs = TABS.filter((t) => status?.features[t.feature]);

  return (
    <div className="sa-app" dir="rtl" lang="ar" data-testid="sa-app">
      <header className="sa-header sa-no-print">
        <div className="sa-school">
          {status?.school.logoDataUrl ? <img className="sa-logo" src={status.school.logoDataUrl} alt="" /> : <span className="sa-logo sa-logo--mark" aria-hidden="true">{status?.school.name.trim()[0] ?? 'إ'}</span>}
          <div>
            <div className="sa-school-name" data-testid="sa-school-name">{status?.school.name ?? '…'}</div>
            <div className="sa-muted">حزمة المدارس السعودية · {userName}</div>
          </div>
        </div>
        <div className="sa-header-actions">
          <a className="sa-link" href="/">الصفحة الرئيسية</a>
          <button className="sa-link" onClick={onSignOut}>تسجيل الخروج</button>
        </div>
      </header>
      {status && (
        <nav className="sa-tabs sa-no-print" aria-label="أقسام الحزمة">
          {tabs.map((t) => (
            <button key={t.tab} className={`sa-tab ${route.tab === t.tab ? 'sa-tab--on' : ''}`} onClick={() => go({ tab: t.tab })} data-testid={`sa-tab-${t.tab}`}>{t.label}</button>
          ))}
        </nav>
      )}
      <main className="sa-main">
        {failed && <div className="sa-card" data-testid="sa-off">هذه الأدوات غير مفعّلة لمدرستك.</div>}
        {!status && !failed && <div className="sa-muted" aria-busy="true">جارٍ التحميل…</div>}
        {status && route.tab === 'settings' && <SettingsPage />}
        {status && route.tab === 'analysis' && !status.features.analysis && <div className="sa-card" data-testid="sa-off">تحليل الاختبارات غير مفعّل لمدرستك.</div>}
        {status && route.tab === 'analysis' && status.features.analysis && (route.id ? <AnalysisReport id={route.id} onBack={() => go({ tab: 'analysis' })} /> : <AnalysisList onOpen={(id) => go({ tab: 'analysis', id })} />)}
        {status && route.tab === 'nafs' && (status.features.nafs ? <NafsPage /> : <div className="sa-card" data-testid="sa-off">التدريب على نمط نافس غير مفعّل لمدرستك.</div>)}
        {status && route.tab === 'curriculum' && (status.features.curriculum ? <CurriculumPage canWrite={status.role !== 'academic_manager'} /> : <div className="sa-card" data-testid="sa-off">بنية المنهج غير مفعّلة لمدرستك.</div>)}
        {status && route.tab === 'time' && (status.features.timesaved ? <TimePage school={status.school} /> : <div className="sa-card" data-testid="sa-off">قياس الوقت غير مفعّل لمدرستك.</div>)}
        {status && route.tab === 'portfolio' && (status.features.portfolio && (status.role === 'teacher' || status.role === 'admin' || status.role === 'enara-admin') ? <PortfolioPage school={status.school} isAdmin={status.role === 'admin' || status.role === 'enara-admin'} /> : <div className="sa-card" data-testid="sa-off">ملف الإنجاز غير مفعّل لك.</div>)}
        {status && route.tab === 'behaviour' && (status.features.behaviour ? <BehaviourPage school={status.school} /> : <div className="sa-card" data-testid="sa-off">السلوك غير مفعّل لمدرستك.</div>)}
        {status && route.tab === 'parents' && !status.features.parents && <div className="sa-card" data-testid="sa-off">تقارير أولياء الأمور غير مفعّلة لمدرستك.</div>}
        {status && route.tab === 'parents' && status.features.parents && (route.id
          ? <ParentReportStaff key={route.id} studentId={route.id} onBack={() => go({ tab: 'parents' })} />
          : <ParentStudentList onOpen={(id) => go({ tab: 'parents', id })} />)}
        {status && route.tab === 'lessons' && !status.features.lessons && <div className="sa-card" data-testid="sa-off">تحضير الدروس غير مفعّل لمدرستك.</div>}
        {status && route.tab === 'lessons' && status.features.lessons && (route.id
          ? <LessonEditor key={route.id} id={route.id === 'new' ? undefined : route.id} school={status.school} onSaved={(id) => go({ tab: 'lessons', id })} onBack={() => go({ tab: 'lessons' })} />
          : <LessonList onOpen={(id) => go({ tab: 'lessons', id })} onNew={() => go({ tab: 'lessons', id: 'new' })} />)}
        {status && route.tab === 'spec' && !status.features.spec && <div className="sa-card" data-testid="sa-off">جدول المواصفات غير مفعّل لمدرستك.</div>}
        {status && route.tab === 'spec' && status.features.spec && (route.id
          ? <SpecEditor key={route.id} id={route.id === 'new' ? undefined : route.id} schoolName={status.school.name} onSaved={(id) => go({ tab: 'spec', id })} onBack={() => go({ tab: 'spec' })} />
          : <SpecList onOpen={(id) => go({ tab: 'spec', id })} onNew={() => go({ tab: 'spec', id: 'new' })} />)}
        {status && route.tab === 'import' && (status.features.import ? <ImportPage /> : <div className="sa-card" data-testid="sa-off">الاستيراد غير مفعّل لمدرستك.</div>)}
      </main>
    </div>
  );
};

export default SaudiApp;

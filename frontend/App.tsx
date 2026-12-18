
import React, { useEffect, useState } from 'react';
import { Login } from './pages/Login';
import { AccountLink, accountLinkFromLocation } from './pages/AccountLink';
import { ChangePassword } from './pages/ChangePassword';
import { DemoPortal } from './pages/DemoPortal';
import { StudentLayout, AdminSidebar, Header, staffMenuItems } from './components/Layout';
import { SparkShell } from './components/spark/SparkShell';
import { sectionOfPage, navPageOf, studentSections, type StudentSectionId } from './components/spark/studentNav';
import { teacherSections } from './components/spark/teacherNav';
import { adminSections } from './components/spark/adminNav';
import { enaraSections } from './components/spark/enaraNav';
import { SparkTabs } from './components/spark/Cards';
import { useUiDesign } from './services/useUiDesign';
import { LmsFrameBar, LmsLaunch, LmsPreviewBanner, onLmsLaunchPath } from './pages/LmsLaunch';
import { LmsPicker, onLmsPickerPath } from './pages/LmsPicker';
import { LmsEmailOptIn } from './components/LmsEmailOptIn';
import { isLmsPreview, isLmsSession, lmsSessionClassId, takeLmsTarget, type LmsLandingTarget, fetchLmsStatus, fetchMethodCompareStatus, fetchAssessments, fetchKnowledgeMap, fetchMyAssignments, fetchMyStudyPlan, fetchMyAssessments, fetchStudents, getSessionUser, logout, refreshSession, SESSION_EXPIRED_EVENT, PASSWORD_CHANGE_REQUIRED_EVENT, SessionUser, getParentDeviceToken, resumeParentDevice, fetchParentsAdminStatus, apiRequest, type ParentsAdminStatus, type TutorPanelContext } from './services/apiService';

// Enara Kids: only for students their school moved to the kids interface. Loaded on demand.
const KidsApp = React.lazy(() => import('./kids/KidsApp'));
// Parents Portal: parent accounts only, under /parents. Loaded on demand.
const ParentsApp = React.lazy(() => import('./parents/ParentsApp'));
const BusApp = React.lazy(() => import('./bus/BusApp'));
// Saudi pack (docs/saudi/SAUDI_PACK.md): the school's Saudi tools at /sa, Arabic and right to left. Loaded on demand.
const SaudiApp = React.lazy(() => import('./saudi/SaudiApp'));
const onSaudiPath = () => /^\/sa(\/|$)/.test(window.location.pathname);
// Saudi pack PR 5: a parent's report by its signed link (/sa/r/<token>): no sign-in.
const SaudiPublicReport = React.lazy(() => import('./saudi/ParentReport'));
const saudiReportToken = () => /^\/sa\/r\/([A-Za-z0-9_.-]{20,200})\/?$/.exec(window.location.pathname)?.[1] ?? null;
const onParentsPath = () => /^\/parents(\/|$)/.test(window.location.pathname);
// P0 item 6: a student whose ENARA account came from an LMS (the server says
// so at sign-in), or any LMS session (a staff "preview as student" included).
export const isLmsStudent = () => isLmsSession() || getSessionUser()?.lmsAccount === true;
export const usesKidsApp = (role: string | null | undefined, user: Pick<SessionUser, 'role' | 'uiMode'> | null | undefined) =>
  role === 'student' && user?.role === 'student' && user?.uiMode === 'kids';
import { getSessionUser as sessionUser } from './services/apiService';
import { fetchAccessibilityOverview, loadMyAccessibility, resetMyAccessibility } from './services/accessibility';
import { MyAccessibilityNote } from './components/AccessibilityStudent';
import { examFromAddress, sebHandoffFromAddress } from './services/seb';
import { ACADEMIC_MANAGER_PAGES, academicManagerPage, lmsActivityOfPage, lmsLandingPage, restoreUiRole, showOldAssessmentsTab, staffLandingPage, staffPageAllowed, UiRole } from './services/roleRouting';
import { Assessment, Student } from './types';
import { BookOpen, Building2, CheckCircle2, ChevronRight, ClipboardCheck, FolderOpen, Home, LayoutDashboard, LineChart, ListChecks, MessageSquare, MoreHorizontal, Server, Settings, Sparkles, Users, Wallet } from 'lucide-react';

// Speed (lms-speed-3): every page loads on demand, so the first screen downloads only the shell
// (sign-in, layout) and the page it shows; PageSuspense shows while a page's code arrives.
const People = React.lazy(() => import('./pages/workspace/People').then((m) => ({ default: m.People })));
const LearnerAgeBands = React.lazy(() => import('./pages/workspace/LearnerAgeBands').then((m) => ({ default: m.LearnerAgeBands })));
const AccessibilitySettingsPage = React.lazy(() => import('./pages/workspace/AccessibilitySettings').then((m) => ({ default: m.AccessibilitySettings })));
const StudentDashboard = React.lazy(() => import('./pages/StudentDashboard').then((m) => ({ default: m.StudentDashboard })));
const CoursePage = React.lazy(() => import('./pages/CoursePage').then((m) => ({ default: m.CoursePage })));
const AdminDashboard = React.lazy(() => import('./pages/AdminDashboard').then((m) => ({ default: m.AdminDashboard })));
const CurriculumCenter = React.lazy(() => import('./pages/CurriculumCenter').then((m) => ({ default: m.CurriculumCenter })));
const StudentManagement = React.lazy(() => import('./pages/StudentManagement').then((m) => ({ default: m.StudentManagement })));
const StudentProfile = React.lazy(() => import('./pages/StudentProfile').then((m) => ({ default: m.StudentProfile })));
const AIAssistant = React.lazy(() => import('./components/AIAssistant').then((m) => ({ default: m.AIAssistant })));
const ResearchInsights = React.lazy(() => import('./pages/ResearchInsights').then((m) => ({ default: m.ResearchInsights })));
const LearningEvents = React.lazy(() => import('./pages/LearningEvents').then((m) => ({ default: m.LearningEvents })));
const LearningObjectives = React.lazy(() => import('./pages/LearningObjectives').then((m) => ({ default: m.LearningObjectives })));
const ClassInsights = React.lazy(() => import('./pages/ClassInsights').then((m) => ({ default: m.ClassInsights })));
const SchoolInsights = React.lazy(() => import('./pages/SchoolInsights').then((m) => ({ default: m.SchoolInsights })));
const StudentAssignments = React.lazy(() => import('./pages/StudentAssignments').then((m) => ({ default: m.StudentAssignments })));
const StudyPlan = React.lazy(() => import('./pages/StudyPlan').then((m) => ({ default: m.StudyPlan })));
const AssessmentBuilder = React.lazy(() => import('./pages/teaching/AssessmentBuilder').then((m) => ({ default: m.AssessmentBuilder })));
const ClassAssignments = React.lazy(() => import('./pages/teaching/ClassAssignments').then((m) => ({ default: m.ClassAssignments })));
const ExamIntegrityPage = React.lazy(() => import('./pages/teaching/ExamIntegrityPage').then((m) => ({ default: m.ExamIntegrityPage })));
const GradingReview = React.lazy(() => import('./pages/teaching/GradingReview').then((m) => ({ default: m.GradingReview })));
const QuestionBank = React.lazy(() => import('./pages/teaching/QuestionBank').then((m) => ({ default: m.QuestionBank })));
const TeachingDashboard = React.lazy(() => import('./pages/teaching/TeachingDashboard').then((m) => ({ default: m.TeachingDashboard })));
const LessonPlanner = React.lazy(() => import('./pages/teaching/LessonPlanner').then((m) => ({ default: m.LessonPlanner })));
const AssessmentInterface = React.lazy(() => import('./pages/AssessmentInterface').then((m) => ({ default: m.AssessmentInterface })));
const AssessmentCenter = React.lazy(() => import('./pages/AssessmentCenter').then((m) => ({ default: m.AssessmentCenter })));
const AICredits = React.lazy(() => import('./pages/AICredits').then((m) => ({ default: m.AICredits })));
const EnaraAdminDashboard = React.lazy(() => import('./pages/EnaraAdminDashboard').then((m) => ({ default: m.EnaraAdminDashboard })));
const EnaraCreditManagement = React.lazy(() => import('./pages/EnaraCreditManagement').then((m) => ({ default: m.EnaraCreditManagement })));
const TestResults = React.lazy(() => import('./pages/TestResults').then((m) => ({ default: m.TestResults })));
const RevenueGrowth = React.lazy(() => import('./components/enara/RevenueGrowth').then((m) => ({ default: m.RevenueGrowth })));
const InstitutionCRM = React.lazy(() => import('./components/enara/InstitutionCRM').then((m) => ({ default: m.InstitutionCRM })));
const ContractManagement = React.lazy(() => import('./components/enara/ContractManagement').then((m) => ({ default: m.ContractManagement })));
const PlatformHealth = React.lazy(() => import('./components/enara/PlatformHealth').then((m) => ({ default: m.PlatformHealth })));
const AuditCompliance = React.lazy(() => import('./components/enara/AuditCompliance').then((m) => ({ default: m.AuditCompliance })));
const ROIMetrics = React.lazy(() => import('./components/enara/ROIMetrics').then((m) => ({ default: m.ROIMetrics })));
const Financials = React.lazy(() => import('./components/enara/Financials').then((m) => ({ default: m.Financials })));
const InstitutionAnalytics = React.lazy(() => import('./pages/InstitutionAnalytics').then((m) => ({ default: m.InstitutionAnalytics })));
const CourseTeacherAnalytics = React.lazy(() => import('./pages/CourseTeacherAnalytics').then((m) => ({ default: m.CourseTeacherAnalytics })));
const StudentDeepAnalytics = React.lazy(() => import('./pages/StudentDeepAnalytics').then((m) => ({ default: m.StudentDeepAnalytics })));
const Integrations = React.lazy(() => import('@/pages/Integrations').then((m) => ({ default: m.Integrations })));
const AdminAvatarControlCenter = React.lazy(() => import('./components/enara/AdminAvatarControlCenter').then((m) => ({ default: m.AdminAvatarControlCenter })));
const LmsConnections = React.lazy(() => import('./pages/LmsConnections').then((m) => ({ default: m.LmsConnections })));
const LmsActivityOverview = React.lazy(() => import('./pages/LmsActivity').then((m) => ({ default: m.LmsActivityOverview })));
const LmsActivityStudent = React.lazy(() => import('./pages/LmsActivity').then((m) => ({ default: m.LmsActivityStudent })));
const LmsOnboarding = React.lazy(() => import('./pages/LmsOnboarding').then((m) => ({ default: m.LmsOnboarding })));
const MethodCompare = React.lazy(() => import('./pages/MethodCompare').then((m) => ({ default: m.MethodCompare })));
const LmsSchoolStatus = React.lazy(() => import('./pages/LmsSchoolStatus').then((m) => ({ default: m.LmsSchoolStatus })));
const ParentsAdmin = React.lazy(() => import('./pages/ParentsAdmin').then((m) => ({ default: m.ParentsAdmin })));
const BusAdmin = React.lazy(() => import('./pages/BusAdmin').then((m) => ({ default: m.BusAdmin })));
const AvatarCharacters = React.lazy(() => import('./pages/AvatarCharacters').then((m) => ({ default: m.AvatarCharacters })));
const KnowledgeMap = React.lazy(() => import('./pages/KnowledgeMap').then((m) => ({ default: m.KnowledgeMap })));
const Documents = React.lazy(() => import('./pages/workspace/Documents').then((m) => ({ default: m.Documents })));
const AIChat = React.lazy(() => import('./pages/workspace/AIChat').then((m) => ({ default: m.AIChat })));
const Outcomes = React.lazy(() => import('./pages/workspace/Outcomes').then((m) => ({ default: m.Outcomes })));
const Usage = React.lazy(() => import('./pages/workspace/Usage').then((m) => ({ default: m.Usage })));
const SavingsCenter = React.lazy(() => import('./pages/workspace/SavingsCenter').then((m) => ({ default: m.SavingsCenter })));
const PageSuspense: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <React.Suspense fallback={<div className="p-8 text-center text-slate-500" aria-busy="true">Loading…</div>}>{children}</React.Suspense>
);

type AppState = {
  role: UiRole | null;
  page: string;
  activeAssessment: Assessment | null;
  selectedStudent: Student | null;
  sharedCourseId?: string | null;
  sharedAssessmentId?: string | null;
  completedAssessmentIds: Set<string>;
  /** An LMS activity bound to ENARA work (Phase 3): the assignment to open once. */
  lmsTarget?: LmsLandingTarget | null;
};

// Which view (student / admin / enara-admin) the user signed in to.
const UI_ROLE_KEY = 'enara_ui_role';

const App: React.FC = () => {
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [state, setState] = useState<AppState>(() => {
    const params = new URLSearchParams(window.location.search);
    const courseId = params.get('course');
    const assessmentId = params.get('assessment');
    // LMS step 2: the invite email's "Start connecting" opens the school connection status page.
    const lmsStatusLink = params.get('page') === 'lms-status';
    // LMS emails: "View the connection" (?page=lms, school admins) and a teacher's class (?page=class-assignments&class=...).
    const lmsPageLink = params.get('page') === 'lms';
    const classLink = params.get('page') === 'class-assignments' ? params.get('class') : null;
    if (lmsStatusLink || lmsPageLink || classLink) window.history.replaceState({}, document.title, window.location.pathname);
    
    // Clear the URL parameters so they don't persist on refresh or navigation
    if (courseId || assessmentId) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
    
    // Locked exam: Safe Exam Browser starts on /?exam=<assignment> (backend services/lockedExam.ts). The address is kept
    // as it is (SEB computed its keys for it); the assignment opens once the student is signed in, as an LMS target does.
    const examId = examFromAddress();
    if (examId) {
      try { if (!sessionStorage.getItem('enara_lms_target')) sessionStorage.setItem('enara_lms_target', JSON.stringify({ assignmentId: examId, classId: null })); } catch { /* storage unavailable */ }
    }
    const session = getSessionUser();
    const savedRole = (() => {
      try { return localStorage.getItem(UI_ROLE_KEY) as AppState['role']; } catch { return null; }
    })();
    // Only a portal the account may open; academic managers always get theirs.
    // An LMS student preview (staff account, read-only session) reopens the student view.
    const role = isLmsPreview() && (session?.role === 'teacher' || session?.role === 'admin') ? 'student' : restoreUiRole(session?.role, savedRole);
    // Already signed in (a normal browser with the exam link): open that assignment now.
    const examTarget = examId && role === 'student' && session?.role === 'student' ? takeLmsTarget() : null;
    if (examTarget?.assignmentId) {
      return { role, page: 'assignments-student', lmsTarget: examTarget, activeAssessment: null, selectedStudent: null, sharedCourseId: courseId, sharedAssessmentId: assessmentId, completedAssessmentIds: new Set<string>() };
    }
    return {
      role,
      page: role === 'student' && courseId ? 'courses' : role === 'admin'
        ? (lmsStatusLink && session?.role === 'admin' ? 'lms-status'
          : lmsPageLink && session?.role === 'admin' ? 'lms'
          : classLink && (session?.role === 'teacher' || session?.role === 'admin') ? 'class-assignments'
          : staffLandingPage(session?.role))
        : 'dashboard',
      ...(classLink && role === 'admin' && (session?.role === 'teacher' || session?.role === 'admin') ? { lmsTarget: { classId: classLink } } : {}),
      activeAssessment: null,
      selectedStudent: null,
      sharedCourseId: courseId,
      sharedAssessmentId: assessmentId,
      completedAssessmentIds: new Set<string>()
    };
  });

  // A school admin set this account's password: it chooses its own before anything else loads.
  const [mustChangePassword, setMustChangePassword] = useState(() => !!getSessionUser()?.mustChangePassword);
  React.useEffect(() => {
    const onRequired = () => setMustChangePassword(true);
    window.addEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, onRequired);
    return () => window.removeEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, onRequired);
  }, []);

  const [kidsMode, setKidsMode] = useState(() => usesKidsApp(restoreUiRole(getSessionUser()?.role, (() => { try { return localStorage.getItem(UI_ROLE_KEY); } catch { return null; } })()), getSessionUser()));

  // Staff may move a student to Enara Kids (or back) at any time: re-read the account.
  useEffect(() => {
    if (state.role !== 'student' || mustChangePassword) return;
    refreshSession().then(u => setKidsMode(usesKidsApp('student', u)), () => undefined);
  }, [state.role, mustChangePassword]);
  // Staff: re-read the account once, so a session saved before the school's clock was sent (schoolTimeZone) gets it.
  useEffect(() => {
    if (state.role !== 'admin' && state.role !== 'academic-manager') return;
    if (mustChangePassword || getSessionUser()?.schoolTimeZone) return;
    refreshSession().catch(() => undefined);
  }, [state.role, mustChangePassword]);

  const [userName, setUserName] = useState(() => {
    const session = getSessionUser();
    return session ? session.name || session.email : '';
  });
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // Load the signed-in user's data from the backend.
  React.useEffect(() => {
    // The academic manager portal loads only its own read-only analytics.
    if (!state.role || state.role === 'academic-manager' || mustChangePassword) return;
    // Enara Kids loads its own lists; this layout's lists are not shown then (speed: no repeat call).
    if (state.role === 'student' && kidsMode) return;
    let cancelled = false;
    // LMS students do their work through class assignments (P0 item 6): the
    // older assessment list is not loaded for them.
    const loadAssessments = state.role === 'student' ? (isLmsStudent() ? async () => [] as Assessment[] : fetchMyAssessments) : fetchAssessments;
    loadAssessments()
      .then(list => { if (!cancelled) setAssessments(list); })
      .catch(err => console.warn('Could not load assessments:', err));
    // The school-wide student list is for school admins (teachers see their classes' rosters).
    if (state.role !== 'student' && staffPageAllowed(getSessionUser()?.role, 'students')) {
      fetchStudents()
        .then(list => { if (!cancelled) setStudents(list); })
        .catch(err => console.warn('Could not load students:', err));
    }
    return () => { cancelled = true; };
  }, [state.role, kidsMode, mustChangePassword]);

  // Return to the login screen when the backend rejects the session.
  React.useEffect(() => {
    const onExpired = () => handleLogout();
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  // The page on screen, for the guide accounts' tour (components/guideTour): it waits for the page it asked for, and passes over a
  // page this account does not have. Only an attribute on <body>; nothing reads it otherwise.
  React.useEffect(() => {
    try { document.body.setAttribute('data-enara-page', state.role ? state.page : ''); } catch { /* no document */ }
  }, [state.role, state.page]);

  // Global navigation listener for Quick Jump links
  React.useEffect(() => {
    const handleEnaraNavigate = (e: any) => {
      const { page, assessmentId } = e.detail || {};
      if (assessmentId) {
        startAssessment(assessmentId);
      } else if (page) {
        navigate(page);
      }
    };
    window.addEventListener('enara-navigate', handleEnaraNavigate);
    return () => window.removeEventListener('enara-navigate', handleEnaraNavigate);
  }, [assessments, state.completedAssessmentIds]);

  const handleLogin = (role: UiRole, user: SessionUser) => {
    // A student preview lives in this tab only: it must not change the portal a normal sign-in reopens.
    if (!isLmsPreview()) {
      try { localStorage.setItem(UI_ROLE_KEY, role); } catch { /* storage unavailable */ }
    }
    let page = role === 'student' && state.sharedCourseId ? 'courses' : role === 'admin' ? staffLandingPage(user.role) : 'dashboard';
    let activeAssessment = null;

    // If student and has a shared assessment, go directly to it
    if (role === 'student' && state.sharedAssessmentId) {
      if (state.completedAssessmentIds.has(state.sharedAssessmentId)) {
        alert('You have already completed this assessment. Shared assessments can only be opened once.');
      } else {
        const assessment = assessments.find(a => a.id === state.sharedAssessmentId);
        if (assessment) {
          page = 'taking-assessment';
          activeAssessment = assessment;
        }
      }
    }

    // Opened from an LMS activity bound to ENARA work: go straight to it.
    // "Open in new tab" may reopen the page the student was on instead.
    const lmsTarget = takeLmsTarget();
    page = lmsLandingPage(role, user.role, lmsTarget, page);

    if (role === 'parent' && !onParentsPath()) window.history.pushState({}, '', '/parents');
    setState(prev => ({ ...prev, role, page, activeAssessment, lmsTarget }));
    setMustChangePassword(!!user.mustChangePassword);
    setKidsMode(usesKidsApp(role, user));
    setUserName(user.name || user.email);
  };

  const handleLogout = () => {
    logout();
    try { localStorage.removeItem(UI_ROLE_KEY); } catch { /* storage unavailable */ }
    setAssessments([]);
    setStudents([]);
    setKidsMode(false);
    setMustChangePassword(false);
    if (state.role === 'parent') window.history.replaceState({}, '', '/parents');
    setState(prev => ({ ...prev, role: null, page: 'courses', activeAssessment: null, selectedStudent: null }));
  };

  const openCourse = (courseId: string) => {
    setState(prev => ({ ...prev, page: 'courses', activeAssessment: null, selectedStudent: null, sharedCourseId: courseId }));
  };

  const navigate = (target: string) => {
    // Saudi pack: its own pages at /sa (Arabic, right to left).
    if (target === 'saudi') { window.location.assign('/sa/settings'); return; }
    // Teachers in the staff portal never open school-admin pages.
    const backendRole = getSessionUser()?.role;
    setState(prev => ({ 
      ...prev, 
      page: prev.role === 'admin' && !staffPageAllowed(backendRole, target) ? staffLandingPage(backendRole) : target, 
      activeAssessment: null, 
      selectedStudent: null, 
      // Only clear shared IDs if we're navigating to a different main area
      sharedCourseId: target === 'courses' ? prev.sharedCourseId : null,
      sharedAssessmentId: target === 'taking-assessment' ? prev.sharedAssessmentId : null
    }));
  };

  const viewStudentProfile = (student: Student) => {
    setState(prev => ({ ...prev, page: 'student-profile', selectedStudent: student }));
  };

  const viewStudentDeepAnalytics = (student: Student) => {
    setState(prev => ({ ...prev, page: 'student-analytics', selectedStudent: student }));
  };

  const startAssessment = (assessmentId: string) => {
    if (state.completedAssessmentIds.has(assessmentId)) {
      alert('You have already completed this assessment. Shared assessments can only be opened once.');
      return;
    }
    const assessment = assessments.find(a => a.id === assessmentId);
    if (assessment) {
      setState(prev => ({ ...prev, page: 'taking-assessment', activeAssessment: assessment }));
    }
  };

  const completeAssessment = (score: number) => {
    // The attempt was submitted to the backend; refresh so attempt status/score are current.
    if (state.role === 'student') {
      fetchMyAssessments()
        .then(list => setAssessments(list))
        .catch(err => console.warn('Could not refresh assessments:', err));
    }
    if (state.activeAssessment) {
      const id = state.activeAssessment.id;
      setState(prev => {
        const newCompleted = new Set(prev.completedAssessmentIds);
        newCompleted.add(id);
        return { ...prev, page: 'dashboard', activeAssessment: null, completedAssessmentIds: newCompleted };
      });
    } else {
      setState(prev => ({ ...prev, page: 'dashboard', activeAssessment: null }));
    }
  };

  // "LMS connections" page: only when the LMS integration is switched on (the API answers 404 otherwise).
  const [lmsEnabled, setLmsEnabled] = useState(false);
  useEffect(() => {
    if (state.role !== 'admin' && state.role !== 'enara-admin') return setLmsEnabled(false);
    const backendRole = getSessionUser()?.role;
    if (backendRole !== 'admin' && backendRole !== 'enara-admin') return setLmsEnabled(false);
    fetchLmsStatus().then(() => setLmsEnabled(true)).catch(() => setLmsEnabled(false));
  }, [state.role]);

  // Parents P1: the "Parents" page, only when PARENT_SETTINGS_ENABLED is on (the API answers 404 otherwise).
  // Parents P2: also for a teacher whose school lets teachers issue parent codes (class code sheets).
  const [parentsAdmin, setParentsAdmin] = useState<ParentsAdminStatus | null>(null);
  const parentsAdminEnabled = !!parentsAdmin;
  useEffect(() => {
    const backendRole = getSessionUser()?.role;
    if ((state.role !== 'admin' && state.role !== 'enara-admin') || !['admin', 'enara-admin', 'teacher'].includes(String(backendRole))) return setParentsAdmin(null);
    fetchParentsAdminStatus().then(setParentsAdmin).catch(() => setParentsAdmin(null));
  }, [state.role]);

  // "Method picker vs rules": ENARA team only, while the methodBandit engine switch is on (the API answers 404 otherwise).
  const [methodCompareOn, setMethodCompareOn] = useState(false);
  useEffect(() => {
    if (state.role !== 'enara-admin' || getSessionUser()?.role !== 'enara-admin') return setMethodCompareOn(false);
    fetchMethodCompareStatus().then(() => setMethodCompareOn(true)).catch(() => setMethodCompareOn(false));
  }, [state.role]);

  // Live bus map: the "Bus supervisors" tab, for a school admin when SCHOOL_APP_BUS_LIVE_ENABLED is on (the API answers 404 otherwise).
  const [busAdmin, setBusAdmin] = useState(false);
  useEffect(() => {
    if (state.role !== 'admin' || getSessionUser()?.role !== 'admin') return setBusAdmin(false);
    apiRequest('GET', '/api/school-app/bus-live').then(() => setBusAdmin(true)).catch(() => setBusAdmin(false));
  }, [state.role]);

  // Saudi pack: the "Saudi schools" link for staff of a school with the pack on (the API answers 404 otherwise).
  const [saudiOn, setSaudiOn] = useState(false);
  useEffect(() => {
    if (state.role !== 'admin' || onSaudiPath()) return setSaudiOn(false);
    apiRequest('GET', '/api/sa/status').then(() => setSaudiOn(true)).catch(() => setSaudiOn(false));
  }, [state.role]);

  // Exam integrity (docs/lms/ANTI_CHEAT.md): the "Exam integrity" page for teachers and the director of a school with it on (the API
  // answers 404 when off, 403 for any other role).
  const [integrityOn, setIntegrityOn] = useState(false);
  useEffect(() => {
    const backend = getSessionUser()?.role;
    if (state.role !== 'admin' || (backend !== 'teacher' && backend !== 'admin')) return setIntegrityOn(false);
    apiRequest('GET', '/api/exam-integrity/status').then(() => setIntegrityOn(true)).catch(() => setIntegrityOn(false));
  }, [state.role]);

  // Accessibility week 1 (LMS_ACCESSIBILITY_ENABLED; the API answers 404 while off): a student's settings, set by their teacher or
  // the director, are applied to the page; staff get the "Accessibility" page (teachers, the director, the academic manager read only).
  const [a11yStaff, setA11yStaff] = useState(false);
  useEffect(() => {
    if (state.role === 'student') void loadMyAccessibility(); else resetMyAccessibility();
    const backend = getSessionUser()?.role;
    if ((state.role !== 'admin' && state.role !== 'academic-manager') || !['admin', 'teacher', 'academic_manager'].includes(backend ?? '')) return setA11yStaff(false);
    fetchAccessibilityOverview().then(() => setA11yStaff(true)).catch(() => setA11yStaff(false));
  }, [state.role]);

  const [isTutorOpen, setIsTutorOpen] = useState(false);
  const [tutorMessage, setTutorMessage] = useState<string | null>(null);
  const [tutorSessionId, setTutorSessionId] = useState<string | null>(null);
  // panelContext: the course and lesson open on the course page, for the floating tutor panel.
  const [coursePageContext, setCoursePageContext] = useState<TutorPanelContext | null>(null);

  // "My progress" tab: only when the school has learning intelligence on.
  const [progressEnabled, setProgressEnabled] = useState(false);
  useEffect(() => {
    // Enara Kids (KidsApp) checks its own tabs; this layout is not shown then (speed: no repeat probe).
    if (state.role !== 'student' || kidsMode) return setProgressEnabled(false);
    fetchKnowledgeMap().then(() => setProgressEnabled(true)).catch(() => setProgressEnabled(false));
  }, [state.role, kidsMode]);
  // "Assignments" tab: only when the school has the teaching workflow on.
  const [assignmentsEnabled, setAssignmentsEnabled] = useState(false);
  useEffect(() => {
    if (state.role !== 'student' || kidsMode) return setAssignmentsEnabled(false);
    fetchMyAssignments().then(() => setAssignmentsEnabled(true)).catch(() => setAssignmentsEnabled(false));
  }, [state.role, kidsMode]);
  // "Assessments" tab: with class assignments on, a student's quizzes live
  // under "Assignments"; this older list is shown only when it has something,
  // so students don't see two similar tabs, one of them empty.
  // LMS students never get it (P0 item 6): their work goes through class
  // assignments, which reach the LMS gradebook.
  const showAssessmentsTab = showOldAssessmentsTab({ assignmentsEnabled, oldAssessmentCount: assessments.length, lmsStudent: isLmsStudent() });
  // "Study plan" tab: only when the school has study plans on.
  const [studyPlanEnabled, setStudyPlanEnabled] = useState(false);
  useEffect(() => {
    if (state.role !== 'student' || kidsMode) return setStudyPlanEnabled(false);
    fetchMyStudyPlan().then(() => setStudyPlanEnabled(true)).catch(() => setStudyPlanEnabled(false));
  }, [state.role, kidsMode]);

  // The pages this account's menu offers, for the guide accounts' tour: a step for a page the menu does not have (a feature the
  // school has off) is passed over. Only an attribute on <body>; nothing reads it otherwise.
  const guideMenu = (state.role === 'student'
    ? ['dashboard', 'courses', ...(progressEnabled ? ['progress'] : []), ...(assignmentsEnabled ? ['assignments-student'] : []), ...(studyPlanEnabled ? ['study-plan'] : []), ...(showAssessmentsTab ? ['assessments'] : []), 'results']
    : state.role === 'admin' ? staffMenuItems({ showLms: lmsEnabled, showParents: parentsAdminEnabled, showBus: busAdmin, showSaudi: saudiOn, showIntegrity: integrityOn, showAccessibility: a11yStaff }).map((m) => m.id) : []
  ).join(' ');
  useEffect(() => {
    try { document.body.setAttribute('data-enara-menu', guideMenu); } catch { /* no document */ }
  }, [guideMenu]);

  const handleAskTutor = (message: string, sessionId?: string) => {
    if (sessionId) setTutorSessionId(sessionId);
    setTutorMessage(message);
    setIsTutorOpen(true);
    // Clear message after passing it to prevent repeated triggers on state updates
    setTimeout(() => setTutorMessage(null), 100);
  };

  // A launch from an LMS (docs/lms): exchange the one-time token, then open the app.
  // Parents P1: a remembered parent device (code-first sign-in) opens the portal
  // without signing in again; the device token is exchanged for a new session.
  const [resumingDevice, setResumingDevice] = useState(() => !state.role && onParentsPath() && !!getParentDeviceToken());
  const [sebEntry, setSebEntry] = useState(() => sebHandoffFromAddress());
  useEffect(() => {
    if (!resumingDevice) return;
    resumeParentDevice()
      .then((user) => { if (user && user.role === 'parent') handleLogin('parent', user); })
      .catch(() => undefined)
      .finally(() => setResumingDevice(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The design switch (classic stays the default): docs/ux/UX_REDESIGN_PLAN.md.
  const design = useUiDesign();
  // Live bus map: the bus supervisor's phone. Its own sign-in (a code from the school), never an ENARA session.
  if (/^\/bus\/?$/.test(window.location.pathname)) return <React.Suspense fallback={null}><BusApp /></React.Suspense>;
  if (saudiReportToken()) return <React.Suspense fallback={null}><SaudiPublicReport token={saudiReportToken()!} /></React.Suspense>;
  if (onLmsLaunchPath()) return <LmsLaunch onReady={handleLogin} />;
  // Locked exam: an LMS student arriving in Safe Exam Browser with a one-time code (services/seb.ts).
  if (sebEntry) return <LmsLaunch seb={sebEntry} onReady={(role, user) => { setSebEntry(null); handleLogin(role, user); }} />;
  // LMS Phase 2: the activity picker (a teacher's "Select content" in the LMS).
  if (onLmsPickerPath()) return <LmsPicker />;

  // Invitation and password-reset links open their own page (P22).
  if (resumingDevice) return <div className="min-h-screen flex items-center justify-center text-slate-500">Loading…</div>;

  const accountLink = accountLinkFromLocation();
  if (accountLink) return <AccountLink kind={accountLink.kind} token={accountLink.token} />;

 // Public partner demo: one-click sign-in into a fresh demo school.
  if (!state.role && window.location.pathname.replace(/\/$/, '') === '/demo') {
    return <DemoPortal onStart={handleLogin} />;
  }

  if (!state.role) {
    return (
      <Login 
        onLogin={handleLogin} 
        isSharedCourse={!!state.sharedCourseId} 
        isSharedAssessment={!!state.sharedAssessmentId}
        initialPortal={onParentsPath() ? 'parent' : undefined}
      />
    );
  }

  if (mustChangePassword) {
    return (
      <ChangePassword
        email={getSessionUser()?.email}
        onDone={(user) => { setMustChangePassword(false); setUserName(user.name || user.email); setKidsMode(usesKidsApp(state.role, user)); }}
        onSignOut={handleLogout}
      />
    );
  }

  // Saudi pack: staff (teachers, school admins, academic managers) open the school's Saudi tools at /sa.
  if (onSaudiPath() && (state.role === 'admin' || state.role === 'academic-manager')) {
    return (
      <React.Suspense fallback={<div className="min-h-screen flex items-center justify-center text-slate-500">…</div>}>
        <SaudiApp userName={userName} onSignOut={handleLogout} design={design} />
      </React.Suspense>
    );
  }

  if (state.role === 'parent') {
    return (
      <React.Suspense fallback={<div className="min-h-screen flex items-center justify-center text-slate-500">Loading…</div>}>
        <ParentsApp userName={userName} onSignOut={handleLogout} />
      </React.Suspense>
    );
  }

  if (state.role === 'student' && kidsMode) {
    return (
      <React.Suspense fallback={<div className="min-h-screen flex items-center justify-center text-slate-500">Loading…</div>}>
        <KidsApp
          userName={userName}
          tourPending={getSessionUser()?.tourPending}
          sharedAssessmentId={state.sharedAssessmentId}
          sharedCourseId={state.sharedCourseId}
          lmsAssignmentId={state.lmsTarget?.assignmentId}
          lmsPage={state.lmsTarget?.page}
          lmsStudent={isLmsStudent()}
          onSignOut={handleLogout}
        />
      </React.Suspense>
    );
  }

  if (state.role === 'student') {
    if (state.page === 'taking-assessment' && state.activeAssessment) {
      // Full screen, no menu. In Spark the test keeps the Spark colours, font and corners (sparkSkin.css).
      return (
        <div className={design === 'spark' ? 'spark sp-focus' : 'min-h-screen bg-slate-50'}>
          <PageSuspense>
          <AssessmentInterface 
            assessment={state.activeAssessment} 
            onComplete={completeAssessment}
            onAskTutor={handleAskTutor}
            onCancel={() => {
              if (state.sharedAssessmentId) {
                handleLogout();
              } else {
                navigate('dashboard');
              }
            }}
          />
          </PageSuspense>
        </div>
      );
    }

    // If it's a shared assessment link, we don't show the full layout with sidebar/tabs
    if (state.sharedAssessmentId && state.page === 'dashboard') {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-[2.5rem] p-10 shadow-xl border border-slate-100 text-center">
            <div className="w-20 h-20 bg-teal-50 text-teal-600 rounded-3xl flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 size={40} />
            </div>
            <h2 className="text-2xl font-bold text-slate-900 mb-2">Assessment Completed</h2>
            <p className="text-slate-500 mb-8">Thank you for completing the assessment. Your results have been recorded.</p>
            <button 
              onClick={handleLogout}
              className="w-full py-4 bg-slate-900 text-white rounded-2xl font-bold hover:bg-slate-800 transition-all"
            >
              Close and Logout
            </button>
          </div>
        </div>
      );
    }

    const studentTabs: string[][] = [['dashboard', 'Home'], ['courses', 'My learning'], ...(progressEnabled ? [['progress', 'My progress']] : []), ...(assignmentsEnabled ? [['assignments-student', 'Assignments']] : []), ...(studyPlanEnabled ? [['study-plan', 'Study plan']] : []), ...(showAssessmentsTab ? [['assessments', 'Assessments']] : []), ['results', 'Results']];
    const studentPages = (
              <PageSuspense>
              {state.page === 'dashboard' && <StudentDashboard onStartAssessment={startAssessment} onNavigate={navigate} onOpenCourse={openCourse} onAskTutor={handleAskTutor} assessments={assessments} design={design} onOpenTutor={() => setIsTutorOpen(true)} />}
              {state.page === 'courses' && <CoursePage initialCourseId={state.sharedCourseId} onContextChange={setCoursePageContext} />}
              {state.page === 'progress' && <KnowledgeMap onAskTutor={handleAskTutor} onOpenCourses={() => navigate('courses')} />}
              {state.page === 'results' && <TestResults completedIds={state.completedAssessmentIds} onAskTutor={handleAskTutor} onOpenStudyPlan={studyPlanEnabled ? () => navigate('study-plan') : undefined} />}
              {state.page === 'assignments-student' && <StudentAssignments onAskTutor={handleAskTutor} initialAssignmentId={state.lmsTarget?.assignmentId} />}
              {state.page === 'study-plan' && <StudyPlan onAskTutor={handleAskTutor} onNavigate={navigate} />}
              {/* LMS Phase 8: the tutor, live avatar or diagnostic activity an LMS launch opened (no grade). */}
              {lmsActivityOfPage(state.page) && (
                <LmsActivityStudent
                  key={state.page}
                  kind={lmsActivityOfPage(state.page)!}
                  classId={state.lmsTarget?.classId ?? lmsSessionClassId()}
                  onOpenTutor={() => setIsTutorOpen(true)}
                  onAskTutor={handleAskTutor}
                />
              )}
              {state.page === 'assessments' && (
                <div className="p-8 max-w-7xl mx-auto">
                  <h2 className="text-2xl font-bold text-slate-900 mb-6">Your Assessments</h2>
                  <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {assessments.map(asm => {
                      // The backend only lets students start active or in-progress assessments.
                      const isOpen = asm.status === 'active' || asm.status === 'in-progress';
                      return (
                        <div key={asm.id} className="bg-white rounded-2xl p-6 shadow-sm border border-slate-100">
                          <div className="flex justify-between items-start mb-4">
                            <span className="px-2 py-1 rounded-lg bg-teal-50 text-teal-700 text-[10px] font-bold uppercase tracking-wider">
                              {asm.subject}
                            </span>
                          </div>
                          <h3 className="font-bold text-slate-900 mb-1">{asm.title}</h3>
                          <p className="text-xs text-slate-500 mb-6">{asm.questions.length} Questions • {asm.duration} mins</p>
                          <button
                            onClick={() => startAssessment(asm.id)}
                            disabled={!isOpen}
                            className="w-full py-3 bg-slate-900 text-white rounded-xl font-bold text-sm hover:bg-slate-800 transition-all disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed"
                          >
                            {isOpen ? 'Start Assessment' : asm.status === 'completed' ? 'Closed' : 'Not open yet'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              </PageSuspense>
    );
    // panelContext: the floating panel teaches from the course page's open course and lesson, or the LMS tutor activity's class.
    const lmsTutorClassId = lmsActivityOfPage(state.page) === 'tutor' ? (state.lmsTarget?.classId ?? lmsSessionClassId()) : null;
    const tutorPanelContext: TutorPanelContext | null = state.page === 'courses' ? coursePageContext : lmsTutorClassId ? { courseId: lmsTutorClassId } : null;
    const studentAssistant = (
          <React.Suspense fallback={null}>
          <AIAssistant 
            students={students} 
            assessments={assessments} 
            role="student"
            isOpen={isTutorOpen}
            onToggle={setIsTutorOpen}
            externalMessage={tutorMessage}
            externalSessionId={tutorSessionId}
            panelContext={tutorPanelContext}
            onNavigate={navigate}
            onStartAssessment={startAssessment}
          />
          </React.Suspense>
    );
    if (design === 'spark') {
      // Redesign step 3: five sections; each keeps its pages as tabs (components/spark/studentNav.ts).
      const sections = studentSections({ progress: progressEnabled, assignments: assignmentsEnabled, studyPlan: studyPlanEnabled, oldAssessments: showAssessmentsTab });
      const icons: Record<StudentSectionId, typeof Home> = { home: Home, courses: BookOpen, assignments: ClipboardCheck, tutor: MessageSquare, progress: LineChart };
      const section = sectionOfPage(sections, state.page);
      return (
        <SparkShell
          groups={[{ items: sections.map((s) => ({ id: s.id, label: s.label, icon: icons[s.id] })) }]}
          active={section?.id ?? ''}
          onNavigate={(id) => {
            if (id === 'tutor') { setIsTutorOpen(true); return; }
            const target = sections.find((s) => s.id === id);
            if (target?.tabs[0]) navigate(target.tabs[0].page);
          }}
          userName={userName} roleLabel="Student" scope="student" onLogout={handleLogout}
          banner={<><LmsFrameBar page={state.page} /><LmsPreviewBanner /><MyAccessibilityNote /></>} aside={studentAssistant}>
          <div className="p-4 sm:p-8">
            {section && <SparkTabs label={section.label} tabs={section.tabs.map((t) => ({ id: t.page, label: t.label }))} active={state.page} onSelect={navigate} />}
            {studentPages}
          </div>
        </SparkShell>
      );
    }

    return (
      <div className="flex flex-col h-screen overflow-hidden">
        <LmsFrameBar page={state.page} />
        <LmsPreviewBanner />
        <MyAccessibilityNote />
        <Header 
          role="student" 
          userName={userName} 
          onLogout={handleLogout} 
        />
        <div className="flex-1 flex overflow-hidden relative">
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* Sub Navigation */}
            {/* Phone (owner, 7 Dec 2026): tabs scroll sideways, a fade on the right says there is more, the open tab scrolls into view. */}
            <div className="relative shrink-0">
            <div className="bg-white border-b border-gray-200 px-4 sm:px-8 py-2 overflow-x-auto whitespace-nowrap no-scrollbar" data-tour="guide-menu">
              <div className="flex gap-5 sm:gap-8 pe-6 sm:pe-0">
                {studentTabs.map(([tab, label]) => (
                  <button
                    key={tab}
                    data-tour={tab}
                    ref={state.page === tab ? (el) => { if (el && el.dataset.shown !== '1') { el.dataset.shown = '1'; el.scrollIntoView?.({ block: 'nearest', inline: 'center' }); } } : (el) => { if (el) el.dataset.shown = ''; }}
                    onClick={() => navigate(tab)}
                    className={`py-3 px-1 text-sm sm:text-[15px] font-semibold transition-colors border-b-2 ${
                      state.page === tab 
                      ? 'border-teal-600 text-teal-700' 
                      : 'border-transparent text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div aria-hidden="true" className="sm:hidden pointer-events-none absolute inset-y-0 right-0 w-14 bg-gradient-to-l from-white via-white/80 to-transparent flex items-center justify-end pe-1">
              <ChevronRight size={18} className="text-slate-400" />
            </div>
            </div>
            
            <main className="flex-1 overflow-y-auto p-4 sm:p-8" data-tour="guide-content">
            
              {studentPages}
            </main>
          </div>
          {studentAssistant}
        </div>
      </div>
    );
  }

  if (state.role === 'academic-manager') {
    const amPages_ = ACADEMIC_MANAGER_PAGES.filter((p) => p.page !== 'accessibility' || a11yStaff);
    const page = academicManagerPage(state.page);
    const amPages = (
          <PageSuspense>
          {page === 'dashboard' && <InstitutionAnalytics />}
          {/* P4: read-only school outcome aggregates (no class filter, no student timeline). */}
          {page === 'dashboard' && <Outcomes allowClassFilter={false} showTimeline={false} />}
          {/* Option B: read-only for academic managers (the server returns canEdit=false and rejects writes). */}
          {page === 'age-bands' && <LearnerAgeBands />}
          {/* Accessibility week 1: read only for academic managers (the server rejects their writes). */}
          {page === 'accessibility' && a11yStaff && <AccessibilitySettingsPage />}
          </PageSuspense>
    );
    if (design === 'spark') {
      return (
        <SparkShell groups={[{ items: amPages_.map(({ page: id, label }) => ({ id, label, icon: id === 'dashboard' ? LayoutDashboard : Users })) }]}
          active={page} onNavigate={navigate} userName={userName} roleLabel="Academic manager" scope="school" onLogout={handleLogout}>
          {amPages}
        </SparkShell>
      );
    }
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <Header role="academic-manager" userName={userName} onLogout={handleLogout} />
        <div className="bg-white border-b border-gray-200 px-4 sm:px-8 py-2 flex gap-6">
          {amPages_.map(({ page: tab, label }) => (
            <button
              key={tab}
              onClick={() => navigate(tab)}
              className={`py-3 px-1 text-[15px] font-semibold border-b-2 ${page === tab ? 'border-teal-600 text-teal-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <main className="flex-1 overflow-y-auto">
          {amPages}
        </main>
      </div>
    );
  }

  if (state.role === 'enara-admin') {
    const enaraPages = (
            <PageSuspense>
            {state.page === 'dashboard' && <EnaraAdminDashboard onNavigate={navigate} />}
            {state.page === 'revenue' && <RevenueGrowth />}
            {state.page === 'institutions' && <InstitutionCRM onNavigate={navigate} />}
            {state.page === 'contracts' && <ContractManagement />}
            {state.page === 'health' && <PlatformHealth />}
            {state.page === 'roi' && <ROIMetrics />}
            {state.page === 'financials' && <Financials />}
            {state.page === 'audit' && <AuditCompliance />}
            {state.page === 'learning-events' && <LearningEvents />}
            {state.page === 'learning-objectives' && <LearningObjectives />}
            {state.page === 'class-insights' && <ClassInsights initialClassId={state.lmsTarget?.classId ?? undefined} />}
            {state.page === 'school-insights' && <SchoolInsights isEnaraAdmin />}
            {state.page === 'credits' && <AICredits isEnaraAdmin={true} />}
            {state.page === 'credit-management' && <EnaraCreditManagement />}
            {state.page === 'integrations' && <Integrations />}
            {state.page === 'lms' && lmsEnabled && <LmsConnections />}
            {state.page === 'lms-onboarding' && lmsEnabled && <LmsOnboarding />}
            {state.page === 'parents-admin' && parentsAdmin && <ParentsAdmin status={parentsAdmin} />}
            {state.page === 'live-avatars' && <AdminAvatarControlCenter />}
            {/* Avatar characters: admins only (server-enforced: /api/admin/avatar-characters). */}
            {state.page === 'avatar-characters' && sessionUser()?.role === 'enara-admin' && <AvatarCharacters />}
            {/* Method picker (shadow) vs rules: ENARA admins only (server-enforced: /api/method-compare, 404 while methodBandit is off). */}
            {state.page === 'method-compare' && methodCompareOn && <MethodCompare />}
            {state.page === 'settings' && <div className="p-20 text-center text-slate-400">Platform Global Settings</div>}
            </PageSuspense>
    );
    if (design === 'spark') {
      // Redesign step 6: five sections; each keeps its pages as tabs (components/spark/enaraNav.ts).
      const sections = enaraSections(staffMenuItems({ isEnaraAdmin: true, showLms: lmsEnabled, showParents: parentsAdminEnabled, showMethodCompare: methodCompareOn }));
      const icons: Record<string, typeof Home> = { overview: LayoutDashboard, schools: Building2, money: Wallet, platform: Server, learning: LineChart, more: MoreHorizontal };
      const section = sectionOfPage(sections, state.page);
      return (
        <SparkShell groups={[{ items: sections.map((x) => ({ id: x.id, label: x.label, icon: icons[x.id] ?? MoreHorizontal })) }]}
          active={section?.id ?? ''}
          onNavigate={(id) => { const target = sections.find((x) => x.id === id); if (target?.tabs[0]) navigate(target.tabs[0].page); }}
          userName={userName} roleLabel="ENARA team" scope="enara" onLogout={handleLogout}>
          <div className="p-4 sm:p-8">
            {section && <SparkTabs label={section.label} tabs={section.tabs.map((t) => ({ id: t.page, label: t.label }))} active={state.page} onSelect={navigate} />}
            {enaraPages}
          </div>
        </SparkShell>
      );
    }
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <Header 
          role="enara-admin" 
          userName={userName} 
          onLogout={handleLogout} 
          onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
          onBack={state.page !== 'dashboard' ? () => navigate('dashboard') : undefined}
        />
        <div className="flex-1 flex overflow-hidden relative">
          <AdminSidebar 
            activeTab={state.page} 
            onNavigate={navigate} 
            isOpen={isSidebarOpen}
            onClose={() => setIsSidebarOpen(false)}
            isEnaraAdmin={true}
            role="enara-admin"
            showLms={lmsEnabled}
            showParents={parentsAdminEnabled}
            showMethodCompare={methodCompareOn}
          />
          <main className="flex-1 overflow-y-auto p-8">
            {enaraPages}
          </main>
          {/* P22: the AI data assistant is for school admins only (server-enforced);
              ENARA admins use the read-only insight pages. */}
        </div>
      </div>
    );
  }

  const staffPages = (
          <PageSuspense>
          {/* LMS emails (D2): a teacher from the LMS is asked once whether Enara may email them. */}
          {isLmsSession() && !isLmsPreview() && sessionUser()?.role === 'teacher' && <LmsEmailOptIn />}
          {state.page === 'dashboard' && <AdminDashboard onNavigate={navigate} students={students} setStudents={setStudents} onViewStudent={viewStudentProfile} onViewDeepAnalytics={viewStudentDeepAnalytics} design={design} />}
          {state.page === 'course-intelligence' && <CourseTeacherAnalytics onViewStudent={viewStudentDeepAnalytics} onNavigate={staffPageAllowed(sessionUser()?.role, 'lesson-planner') ? navigate : undefined} />}
          {state.page === 'institution-analytics' && <InstitutionAnalytics />}
          {state.page === 'student-analytics' && state.selectedStudent && (
            <StudentDeepAnalytics student={state.selectedStudent} onBack={() => navigate('dashboard')} />
          )}
          {state.page === 'partners' && <div className="p-20 text-center text-slate-400">Partner Management & CRM</div>}
          {state.page === 'programmes' && <div className="p-20 text-center text-slate-400">Programmes & Cohort Management</div>}
          {state.page === 'students' && (
            <StudentManagement 
              students={students} 
              setStudents={setStudents} 
              onViewStudent={viewStudentProfile} 
              onViewDeepAnalytics={viewStudentDeepAnalytics}
              onImport={sessionUser()?.role === 'admin' ? () => navigate('people') : undefined}
            />
          )}
          {(state.page === 'engagement' || state.page === 'analytics') && <ResearchInsights />}
          {state.page === 'learning-events' && <LearningEvents />}
          {state.page === 'learning-objectives' && <LearningObjectives />}
          {state.page === 'class-insights' && <ClassInsights />}
          {state.page === 'school-insights' && <SchoolInsights />}
          {state.page === 'documents' && <Documents />}
          {state.page === 'ai-chat' && <AIChat />}
          {state.page === 'outcomes' && <Outcomes />}
          {/* P5: Workspace Admin only; the server enforces workspace:billing too. */}
          {state.page === 'usage' && sessionUser()?.role === 'admin' && <Usage />}
          {state.page === 'people' && (sessionUser()?.role === 'admin' || sessionUser()?.role === 'enara-admin') && <People />}
          {/* Option B: Workspace Admin edits learner age bands; the server enforces it. */}
          {state.page === 'age-bands' && sessionUser()?.role === 'admin' && <LearnerAgeBands />}
          {/* Accessibility week 1: the director and teachers set students' accessibility (server-enforced; 404 while LMS_ACCESSIBILITY_ENABLED is off). */}
          {state.page === 'accessibility' && a11yStaff && <AccessibilitySettingsPage />}
          {state.page === 'savings' && sessionUser()?.role === 'admin' && <SavingsCenter />}
          {/* LMS connections (docs/lms): school admins; the server enforces it and is off unless LMS_LTI_ENABLED. */}
          {state.page === 'lms' && lmsEnabled && sessionUser()?.role === 'admin' && <LmsConnections />}
          {/* LMS step 2 (S5): the school connection status page, own school only (server-enforced; teachers never). */}
          {state.page === 'lms-status' && lmsEnabled && sessionUser()?.role === 'admin' && sessionUser()?.institutionId && <LmsSchoolStatus institutionId={sessionUser()!.institutionId!} isEnara={false} />}
          {/* Parents P1: the school's Parents card (school admins; server-enforced, off unless PARENT_SETTINGS_ENABLED). */}
          {state.page === 'parents-admin' && parentsAdmin && (sessionUser()?.role === 'admin' || sessionUser()?.role === 'teacher') && <ParentsAdmin status={parentsAdmin} />}
          {state.page === 'bus-admin' && busAdmin && sessionUser()?.role === 'admin' && <BusAdmin />}
          {/* Avatar characters: admins only (server-enforced: /api/admin/avatar-characters). */}
          {state.page === 'avatar-characters' && (sessionUser()?.role === 'admin' || sessionUser()?.role === 'enara-admin') && <AvatarCharacters />}
          {state.page === 'assessment-builder' && <AssessmentBuilder />}
          {state.page === 'class-assignments' && <ClassAssignments initialClassId={state.lmsTarget?.classId ?? undefined} initialAssignmentId={state.lmsTarget?.assignmentId} />}
          {state.page === 'grading' && <GradingReview />}
          {state.page === 'question-bank' && <QuestionBank />}
          {state.page === 'exam-integrity' && integrityOn && <ExamIntegrityPage />}
          {state.page === 'teaching' && <TeachingDashboard initialClassId={state.lmsTarget?.classId ?? undefined} design={design} onNavigate={navigate} firstName={userName.split(' ')[0]} />}
          {/* LMS Phase 8: a teacher's view of a tutor, live avatar or diagnostic activity for the course's class. */}
          {lmsActivityOfPage(state.page) && <LmsActivityOverview key={state.page} kind={lmsActivityOfPage(state.page)!} classId={state.lmsTarget?.classId ?? lmsSessionClassId()} />}
          {state.page === 'lesson-planner' && <LessonPlanner />}
          {state.page === 'operations' && <div className="p-20 text-center text-slate-400">Operational Efficiency & Resource Management</div>}
          {/* Integrations (API keys) is for Enara admins only. */}
          {state.page === 'live-avatars' && <AdminAvatarControlCenter />}
          {state.page === 'governance' && <div className="p-20 text-center text-slate-400">Platform Governance & Security</div>}
          {state.page === 'compliance' && <div className="p-20 text-center text-slate-400">Accessibility & Compliance Audits</div>}
          {state.page === 'curriculum' && <CurriculumCenter />}
          {state.page === 'assignments' && <AssessmentCenter assessments={assessments} setAssessments={setAssessments} onNavigate={staffPageAllowed(sessionUser()?.role, 'assessment-builder') ? navigate : undefined} />}
          {state.page === 'credits' && <AICredits />}
          {state.page === 'settings' && <div className="p-20 text-center text-slate-400">Institution Configuration</div>}
          {state.page === 'student-profile' && state.selectedStudent && (
            <StudentProfile 
              student={state.selectedStudent} 
              onBack={() => navigate('students')} 
              onViewDeepAnalytics={() => viewStudentDeepAnalytics(state.selectedStudent!)}
            />
          )}
          </PageSuspense>
  );
  // Not on the exam integrity or grading pages: the floating button would sit over a flag's evidence or a criterion's score and
  // reason on a phone.
  const staffAssistant = <>{sessionUser()?.role === 'admin' && state.page !== 'exam-integrity' && state.page !== 'grading' && (
          <React.Suspense fallback={null}>
          <AIAssistant
            students={students}
            assessments={assessments}
            role="admin"
            isOpen={isTutorOpen}
            onToggle={setIsTutorOpen}
            externalMessage={tutorMessage}
            onNavigate={navigate}
          />
          </React.Suspense>
        )}</>;
  if (design === 'spark') {
    const backendRole = sessionUser()?.role;
    const isTeacher = backendRole === 'teacher';
    const menu = staffMenuItems({ showLms: lmsEnabled, showParents: parentsAdminEnabled, showBus: busAdmin, showSaudi: saudiOn, showIntegrity: integrityOn, showAccessibility: a11yStaff });
    // Redesign steps 4 and 5: seven sections each for teachers and school admins; each section keeps its
    // pages as tabs (components/spark/teacherNav.ts, adminNav.ts).
    const sections: { id: string; label: string; tabs: { page: string; label: string }[] }[] = isTeacher ? teacherSections(menu) : adminSections(menu);
    const icons: Record<string, typeof Home> = {
      today: Home, overview: LayoutDashboard, classes: Users, people: Users, assessments: ClipboardCheck, grading: ListChecks, 'lesson-plans': BookOpen,
      content: FolderOpen, ask: Sparkles, insights: LineChart, ai: Sparkles, settings: Settings, more: MoreHorizontal,
    };
    if (!isTeacher) icons.classes = BookOpen;
    const navPage = navPageOf(state.page);
    const section = sectionOfPage(sections, navPage);
    return (
      <SparkShell groups={[{ items: sections.map((x) => ({ id: x.id, label: x.label, icon: icons[x.id] ?? MoreHorizontal })) }]}
        active={section?.id ?? ''}
        onNavigate={(id) => { const target = sections.find((x) => x.id === id); if (target?.tabs[0]) navigate(target.tabs[0].page); }}
        userName={userName} roleLabel={isTeacher ? 'Teacher' : 'School admin'} scope={isTeacher ? 'teacher' : 'school'}
        onLogout={handleLogout} banner={<><LmsFrameBar page={state.page} /><LmsPreviewBanner /></>} aside={staffAssistant}>
        {section && section.tabs.length > 1 && (
          <div className="px-4 sm:px-8 pt-6 sp-tabwrap">
            <SparkTabs label={section.label} tabs={section.tabs.map((t) => ({ id: t.page, label: t.label }))} active={navPage} onSelect={navigate} />
          </div>
        )}
        {staffPages}
      </SparkShell>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <LmsFrameBar page={state.page} />
      <LmsPreviewBanner />
      <Header 
        role="admin" 
        userName={userName} 
        onLogout={handleLogout} 
        onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
        onBack={state.page !== 'dashboard' ? () => navigate('dashboard') : undefined}
      />
      <div className="flex-1 flex overflow-hidden relative">
        <AdminSidebar 
          activeTab={state.page} 
          onNavigate={navigate} 
          isOpen={isSidebarOpen}
          onClose={() => setIsSidebarOpen(false)}
          role="admin"
          showLms={lmsEnabled}
            showParents={parentsAdminEnabled}
          showBus={busAdmin}
          showSaudi={saudiOn}
          showIntegrity={integrityOn}
          showAccessibility={a11yStaff}
        />
        <main className="flex-1 overflow-y-auto" data-tour="guide-content">
          {staffPages}
        </main>
        {/* P22: model-backed analytics for school admins only (server-enforced). */}
        {staffAssistant}
      </div>
    </div>
  );
};

export default App;

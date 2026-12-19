
import React, { useState } from 'react';
import { nameInitials } from '../services/initials';
import { EnaraLogo } from './brand/EnaraLogo';
import { SchoolLogo } from './brand/SchoolLogo';
import { ProductTour, startTour } from './ProductTour';
import { InterestsDialog, openInterests, useInterestsAvailable } from './InterestPicker';
import { 
  Compass,
  Heart,
  LayoutDashboard, 
  BookOpen, 
  ClipboardCheck, 
  BarChart3, 
  LogOut, 
  Search,
  Users,
  MessageSquare,
  Gauge,
  PiggyBank,
  Milestone,
  Share2,
  Copy,
  Menu,
  X,
  ChevronLeft,
  Building2,
  Zap,
  TrendingUp,
  FileText,
  Activity,
  Target,
  DollarSign,
  ShieldCheck,
  AlertTriangle as ShieldAlert,
  Radio,
  Bot,
  ListChecks,
  Grid3x3,
  UserPlus,
  Accessibility,
  Scale
} from 'lucide-react';
import { getSessionUser } from '../services/apiService';
import { staffPageAllowed } from '../services/roleRouting';
import { PhotoPicker, StudentAvatar, useMyPhoto } from './StudentPhoto';

// The avatar characters menu item, in the browser's language (the page itself has an EN / العربية switch).
const avatarCharactersLabel = (): string => {
  try { return navigator.language?.toLowerCase().startsWith('ar') ? 'شخصيات الأفاتار' : 'Avatar characters'; } catch { return 'Avatar characters'; }
};

interface LayoutProps {
  children: React.ReactNode;
  role: 'student' | 'admin';
  activeTab: string;
  onNavigate: (tab: string) => void;
  onLogout: () => void;
  userName: string;
}

export const Header: React.FC<{ 
  role: string; 
  userName: string; 
  onLogout: () => void; 
  onToggleSidebar?: () => void;
  onBack?: () => void;
}> = ({ role, userName, onLogout, onToggleSidebar, onBack }) => {
  const [showMenu, setShowMenu] = useState(false);


  const isEnaraAdmin = role === 'enara-admin';
  const myPhoto = useMyPhoto(role === 'student');
  const interestsOn = useInterestsAvailable(role === 'student');

  return (
    <header className="sticky top-0 z-50 glass-panel border-b border-gray-200 px-3 sm:px-6 py-3 sm:py-4 flex items-center justify-between">
      <div className="flex items-center gap-1.5 sm:gap-4">
        {onToggleSidebar && (
          <button 
            onClick={onToggleSidebar}
            aria-label="Menu"
            data-tour="guide-menu-button"
            className="lg:hidden p-2 text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
          >
            <Menu size={18} />
          </button>
        )}
        
        {onBack && (
          <button 
            onClick={onBack}
            className="p-1.5 sm:p-2 text-slate-600 hover:bg-slate-100 rounded-lg transition-colors flex items-center gap-1"
          >
            <ChevronLeft size={18} />
            <span className="hidden sm:inline text-sm font-medium">Back</span>
          </button>
        )}

        <div className="flex items-center gap-2 ml-0.5 sm:ml-0">
          <EnaraLogo className="h-9 w-auto text-slate-900 shrink-0" />
          <SchoolLogo size={36} className="shrink-0 border-l border-slate-200 pl-2 ml-1" />
          {role !== 'student' && (
            <span className="hidden sm:inline text-sm font-semibold text-slate-500 border-l border-slate-200 pl-2 ml-1">
              {isEnaraAdmin ? 'Executive' : getSessionUser()?.role === 'teacher' ? 'Teaching' : 'School admin'}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-6">
        <button
          onClick={startTour}
          data-tour="tour-button"
          title="Take a tour of the platform"
          className="flex items-center gap-2 p-1.5 sm:px-3 sm:py-1.5 text-slate-600 hover:bg-slate-100 rounded-lg transition-all text-xs sm:text-sm font-medium border border-slate-200"
        >
          <Compass size={14} />
          <span className="hidden md:inline">Tour</span>
        </button>
        <ProductTour />
        {role === 'student' && <InterestsDialog />}
        <div className="relative">
          <button 
            onClick={() => setShowMenu(!showMenu)}
            data-tour="guide-account"
            className="flex items-center gap-2 sm:gap-3 pl-1.5 sm:pl-2 pr-1 py-1 hover:bg-slate-100 rounded-full transition-colors"
          >
            <div className="flex flex-col items-end hidden md:flex">
              <span className="text-xs sm:text-sm font-semibold text-slate-800">{userName}</span>
              <span className="text-[10px] sm:text-xs text-slate-500 capitalize">{({ teacher: 'teacher', academic_manager: 'academic manager' } as Record<string, string>)[getSessionUser()?.role ?? ''] ?? role}</span>
            </div>
            <StudentAvatar
              photoUrl={role === 'student' ? myPhoto.photoUrl : null}
              initials={nameInitials(userName)}
              name={userName}
              className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full ${isEnaraAdmin ? 'bg-slate-900' : 'bg-teal-600'} text-white text-[10px] sm:text-xs font-bold`}
            />
          </button>
          
          {showMenu && (
            <div className="absolute right-0 mt-2 w-56 bg-white rounded-xl shadow-xl border border-gray-100 py-1 overflow-hidden z-50">
              {role === 'student' && (
                <div className="px-4 py-2.5 border-b border-gray-50">
                  <PhotoPicker label="Change photo" onFile={myPhoto.upload}
                    className="w-full text-left text-sm text-slate-700 hover:text-teal-700 flex items-center gap-2 disabled:opacity-50" />
                  {myPhoto.pending && <p className="mt-1 text-xs text-amber-700">New photo waiting for approval</p>}
                </div>
              )}
              {role === 'student' && interestsOn && (
                <button onClick={() => { setShowMenu(false); openInterests(); }} data-testid="menu-interests"
                  className="w-full px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 flex items-center gap-2 border-b border-gray-50">
                  <Heart size={16} /> My interests
                </button>
              )}
              <button 
                onClick={onLogout}
                className="w-full px-4 py-2.5 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2 border-t border-gray-50"
              >
                <LogOut size={16} /> Sign Out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export interface StaffMenuItem { id: string; label: string; icon: React.ComponentType<{ size?: number; className?: string }>; workspaceAdminOnly?: boolean }

/** The staff menu (school staff or ENARA team), filtered for the signed-in user. Both designs use it. */
export function staffMenuItems({ isEnaraAdmin, showLms, showParents, showBus, showSaudi, showIntegrity, showAccessibility, showMethodCompare }: {
  isEnaraAdmin?: boolean; showLms?: boolean; showParents?: boolean; showBus?: boolean; showSaudi?: boolean; showIntegrity?: boolean; showAccessibility?: boolean;
  /** ENARA team only: "Method picker vs rules" (only while the methodBandit engine switch is on; the API answers 404 otherwise). */
  showMethodCompare?: boolean;
}): StaffMenuItem[] {
  const adminMenuItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'live-avatars', label: 'Live Avatar Control', icon: Radio },
    { id: 'course-intelligence', label: 'Course Intelligence', icon: Activity },
    { id: 'institution-analytics', label: 'Governance', icon: ShieldCheck },
    { id: 'students', label: 'Students', icon: Users },
    { id: 'curriculum', label: 'Curriculum', icon: BookOpen },
    { id: 'assignments', label: 'Assignments', icon: ClipboardCheck },
    { id: 'credits', label: 'AI Credits', icon: Zap },
    { id: 'engagement', label: 'Research & Insights', icon: BarChart3 },
    { id: 'learning-objectives', label: 'Learning Objectives', icon: Target },
    { id: 'class-insights', label: 'Class Insights', icon: Grid3x3 },
    { id: 'school-insights', label: 'School Insights', icon: BarChart3 },
    { id: 'teaching', label: 'Teaching Dashboard', icon: Users },
    { id: 'assessment-builder', label: 'Assessment Builder', icon: FileText },
    { id: 'class-assignments', label: 'Class Assignments', icon: ClipboardCheck },
    { id: 'grading', label: 'Grading', icon: ListChecks },
    { id: 'question-bank', label: 'Question bank', icon: FileText },
    // Exam integrity (docs/lms/ANTI_CHEAT.md): teachers and the director of a school with it on (App decides showIntegrity).
    ...(showIntegrity ? [{ id: 'exam-integrity', label: 'Exam integrity · سلامة الاختبارات', icon: ShieldCheck }] : []),
    { id: 'lesson-planner', label: 'Lesson Planner', icon: BookOpen },
    { id: 'documents', label: 'Documents', icon: FileText },
    { id: 'ai-chat', label: 'AI Chat', icon: MessageSquare },
    { id: 'outcomes', label: 'Outcomes', icon: Milestone },
    // P5: Workspace Admin only (workspace:billing); hidden for teachers.
    { id: 'people', label: 'People', icon: Users, workspaceAdminOnly: true },
    { id: 'age-bands', label: 'Learner Age Bands', icon: Users, workspaceAdminOnly: true },
    // Accessibility week 1 (LMS_ACCESSIBILITY_ENABLED): the director and teachers set students' accessibility (App decides showAccessibility).
    ...(showAccessibility ? [{ id: 'accessibility', label: 'Accessibility · إمكانية الوصول', icon: Accessibility }] : []),
    { id: 'usage', label: 'Usage', icon: Gauge, workspaceAdminOnly: true },
    { id: 'savings', label: 'AI Savings Center', icon: PiggyBank, workspaceAdminOnly: true },
    { id: 'learning-events', label: 'Learning Events', icon: ListChecks },
    ...(showLms ? [{ id: 'lms', label: 'LMS connections', icon: Share2, workspaceAdminOnly: true }] : []),
    // LMS step 2 (S5): the school connection status page, school admins only.
    ...(showLms ? [{ id: 'lms-status', label: 'LMS connection status', icon: ListChecks, workspaceAdminOnly: true }] : []),
    // Parents P1/P2: the school's Parents card and code tools (school admins; teachers only when their school lets them issue codes: App decides showParents).
    ...(showParents ? [{ id: 'parents-admin', label: 'Parents', icon: Users }] : []),
    // Live bus map: the school's bus supervisors, switches, stop pins and running trips (school admins; off unless SCHOOL_APP_BUS_LIVE_ENABLED).
    ...(showBus ? [{ id: 'bus-admin', label: 'Bus supervisors', icon: Radio, workspaceAdminOnly: true }] : []),
    // Saudi pack (LMS_SA_PACK_SCHOOLS): opens /sa.
    ...(showSaudi ? [{ id: 'saudi', label: 'أدوات المدارس السعودية', icon: ClipboardCheck }] : []),
    // Avatar characters: admins only (school admin here; the server refuses every other role).
    { id: 'avatar-characters', label: avatarCharactersLabel(), icon: UserPlus, workspaceAdminOnly: true },
  ];

  const enaraMenuItems = [
    { id: 'dashboard', label: 'Executive Overview', icon: LayoutDashboard },
    { id: 'live-avatars', label: 'Live Avatar Control', icon: Radio },
    { id: 'revenue', label: 'Revenue & Growth', icon: TrendingUp },
    { id: 'institutions', label: 'Institutions (CRM)', icon: Building2 },
    { id: 'contracts', label: 'Contracts', icon: FileText },
    { id: 'health', label: 'Platform Health', icon: Activity },
    { id: 'roi', label: 'ROI & Courses', icon: Target },
    { id: 'financials', label: 'Financials', icon: DollarSign },
    { id: 'audit', label: 'Audit & Compliance', icon: ShieldCheck },
    { id: 'learning-objectives', label: 'Learning Objectives', icon: Target },
    { id: 'class-insights', label: 'Class Insights', icon: Grid3x3 },
    { id: 'school-insights', label: 'School Insights', icon: BarChart3 },
    { id: 'learning-events', label: 'Learning Events', icon: ListChecks },
    { id: 'integrations', label: 'Integrations', icon: Share2 },
    ...(showLms ? [{ id: 'lms', label: 'LMS connections', icon: Share2 }] : []),
    // LMS step 2: "New school" (self-serve onboarding) and every school's status page.
    ...(showLms ? [{ id: 'lms-onboarding', label: 'New school (LMS)', icon: Building2 }] : []),
    // Parents P1: parent access per school and parent usage (all schools).
    ...(showParents ? [{ id: 'parents-admin', label: 'Parents', icon: Users }] : []),
    { id: 'credits', label: 'Credit Reports', icon: Zap },
    { id: 'credit-management', label: 'Credit Management', icon: ShieldAlert },
    { id: 'avatar-characters', label: avatarCharactersLabel(), icon: UserPlus },
    // Method picker (shadow) vs rules: the teaching-method picker's would-be picks next to the rules' picks (read-only).
    ...(showMethodCompare ? [{ id: 'method-compare', label: 'Method picker vs rules', icon: Scale }] : []),
  ];

  const isWorkspaceAdmin = getSessionUser()?.role === 'admin';
  const backendRole = getSessionUser()?.role;
  return isEnaraAdmin
    ? enaraMenuItems
    : adminMenuItems.filter((m) => (!(m as { workspaceAdminOnly?: boolean }).workspaceAdminOnly || isWorkspaceAdmin) && staffPageAllowed(backendRole, m.id));

}

export const AdminSidebar: React.FC<{ 
  activeTab: string; 
  onNavigate: (t: string) => void; 
  isOpen?: boolean; 
  onClose?: () => void;
  isEnaraAdmin?: boolean;
  role?: 'admin' | 'enara-admin';
  /** Show "LMS connections" (only when the LMS integration is on). */
  showLms?: boolean;
  /** Parents P1: show "Parents" (only when PARENT_SETTINGS_ENABLED is on). */
  showParents?: boolean;
  showBus?: boolean;
  /** Saudi pack: the school's Saudi tools at /sa (only when the pack is on for the school). */
  showSaudi?: boolean;
  /** Exam integrity: the "Exam integrity" page (teachers and the director of a school with it on). */
  showIntegrity?: boolean;
  /** Accessibility week 1: the "Accessibility" page (teachers and the director, while LMS_ACCESSIBILITY_ENABLED is on). */
  showAccessibility?: boolean;
  /** ENARA team: the "Method picker vs rules" page (only while the methodBandit engine switch is on). */
  showMethodCompare?: boolean;
}> = ({ activeTab, onNavigate, isOpen, onClose, isEnaraAdmin, role, showLms, showParents, showBus, showSaudi, showIntegrity, showAccessibility, showMethodCompare }) => {
  const menuItems = staffMenuItems({ isEnaraAdmin, showLms, showParents, showBus, showSaudi, showIntegrity, showAccessibility, showMethodCompare });

  const handleNavigate = (id: string) => {
    onNavigate(id);
    if (onClose) onClose();
  };

  return (
    <>
      {/* Mobile Overlay */}
      {isOpen && (
        <div 
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[60] lg:hidden"
          onClick={onClose}
        />
      )}
      
      <aside className={`
        fixed lg:static top-0 left-0 z-[70] lg:z-40 shrink-0
        w-64 border-r border-gray-200 bg-white h-screen lg:h-auto overflow-y-auto 
        transition-transform duration-300 ease-in-out
        ${isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
        py-6 flex flex-col
      `}>
        <div className="lg:hidden px-6 mb-6 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <EnaraLogo className="h-9 w-auto text-slate-900" />
          </div>
          <button onClick={onClose} className="p-2 text-slate-400 hover:text-slate-600">
            <X size={20} />
          </button>
        </div>

        <nav className="px-3 flex-1 space-y-1 overflow-y-auto" data-tour="guide-menu">
          {menuItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
    const activeColorClass = 'bg-teal-50 text-teal-700 font-bold';
    
    const activeIconClass = 'text-teal-600';

    return (
      <button
        key={item.id}
        data-tour={item.id}
        onClick={() => handleNavigate(item.id)}
        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-[15px] transition-colors ${
          isActive 
          ? activeColorClass 
          : 'text-slate-700 hover:bg-slate-100'
        }`}
      >
        <Icon size={20} className={isActive ? activeIconClass : 'text-slate-400'} />
        {item.label}
      </button>
    );
          })}
        </nav>
        
      </aside>
    </>
  );
};

export const StudentLayout: React.FC<{ 
  children: React.ReactNode; 
  activeTab: string; 
  onNavigate: (t: string) => void; 
  userName: string; 
  onLogout: () => void;
  onBack?: () => void;
}> = ({ 
  children, activeTab, onNavigate, userName, onLogout, onBack 
}) => {
  return (
    <div className="min-h-screen bg-slate-50">
      <Header role="student" userName={userName} onLogout={onLogout} onBack={onBack} />
      <div className="max-w-[1600px] mx-auto flex flex-col">
        {/* Sub Navigation */}
        <div className="bg-white border-b border-gray-200 px-4 sm:px-8 py-2 overflow-x-auto whitespace-nowrap no-scrollbar">
          <div className="flex gap-4 sm:gap-8">
            {['courses', 'assessments', 'results'].map((tab) => (
              <button
                key={tab}
                onClick={() => onNavigate(tab)}
                className={`py-3 px-1 text-sm font-semibold transition-all border-b-2 capitalize ${
                  activeTab === tab 
                  ? 'border-teal-600 text-teal-700' 
                  : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                {tab === 'results' ? 'Test Results' : tab}
              </button>
            ))}
          </div>
        </div>
        <main className="flex-1 p-4 pb-24 sm:p-8 sm:pb-28">
          {children}
        </main>
      </div>
    </div>
  );
};

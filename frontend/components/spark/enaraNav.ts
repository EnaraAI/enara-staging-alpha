// The ENARA team menu in the Enara Spark design (docs/ux/UX_REDESIGN_PLAN.md, step 6): five sections
// instead of ~20 items. Each section keeps the existing pages as its tabs, so every page id still works.
//
//   Overview       Executive overview (dashboard)
//   Schools        Institutions · Contracts · New school (LMS) · Parents
//   Money          Revenue · Financials · ROI · Credit reports · Credit management
//   Platform       Health · Audit · Integrations · LMS connections · Live avatars · Characters
//   Learning data  School insights · Class insights · Objectives · Learning events · Method picker vs rules
//
// Built from the real ENARA menu (staffMenuItems with isEnaraAdmin), so a page that is switched off never
// shows, and a page added to the classic menu later lands under "More".
import { buildSections, type SectionSpec } from './teacherNav';

export type EnaraSectionId = 'overview' | 'schools' | 'money' | 'platform' | 'learning' | 'more';

const SPEC: SectionSpec<Exclude<EnaraSectionId, 'more'>>[] = [
  { id: 'overview', label: 'Overview', tabs: [{ page: 'dashboard', label: 'Overview' }] },
  {
    id: 'schools', label: 'Schools',
    tabs: [{ page: 'institutions', label: 'Institutions' }, { page: 'contracts', label: 'Contracts' }, { page: 'lms-onboarding', label: 'New school (LMS)' }, { page: 'parents-admin', label: 'Parents' }],
  },
  {
    id: 'money', label: 'Money',
    tabs: [{ page: 'revenue', label: 'Revenue' }, { page: 'financials', label: 'Financials' }, { page: 'roi', label: 'ROI & courses' }, { page: 'credits', label: 'Credit reports' }, { page: 'credit-management', label: 'Credit management' }],
  },
  {
    id: 'platform', label: 'Platform',
    tabs: [{ page: 'health', label: 'Health' }, { page: 'audit', label: 'Audit' }, { page: 'integrations', label: 'Integrations' }, { page: 'lms', label: 'LMS connections' }, { page: 'live-avatars', label: 'Live avatars' }, { page: 'avatar-characters', label: 'Characters' }],
  },
  {
    id: 'learning', label: 'Learning data',
    tabs: [{ page: 'school-insights', label: 'School insights' }, { page: 'class-insights', label: 'Class insights' }, { page: 'learning-objectives', label: 'Objectives' }, { page: 'learning-events', label: 'Learning events' }, { page: 'method-compare', label: 'Method picker vs rules' }],
  },
];

export function enaraSections(menu: { id: string; label: string }[]) {
  return buildSections(SPEC, menu);
}

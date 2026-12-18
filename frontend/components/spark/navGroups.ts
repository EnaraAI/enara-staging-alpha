// Groups the existing menus for the Enara Spark sidebar (step 2). Every page keeps its id; steps 3 to 7
// then cut each role's menu down (docs/ux/UX_REDESIGN_PLAN.md).
import type { ComponentType } from 'react';

export interface NavItem { id: string; label: string; icon: ComponentType<{ size?: number; className?: string }>; count?: number }
export interface NavGroup { title?: string; items: NavItem[] }

type GroupSpec = { title?: string; ids: string[] };

const SCHOOL_STAFF: GroupSpec[] = [
  { ids: ['dashboard'] },
  { title: 'Teach', ids: ['teaching', 'class-assignments', 'assessment-builder', 'assignments', 'grading', 'question-bank', 'exam-integrity', 'lesson-planner', 'curriculum', 'documents'] },
  { title: 'People', ids: ['students', 'people', 'parents-admin', 'bus-admin', 'age-bands', 'accessibility'] },
  { title: 'Insights', ids: ['course-intelligence', 'institution-analytics', 'school-insights', 'class-insights', 'learning-objectives', 'outcomes', 'engagement', 'learning-events'] },
  { title: 'AI', ids: ['ai-chat', 'live-avatars', 'avatar-characters', 'credits', 'usage', 'savings'] },
  { title: 'Setup', ids: ['lms', 'lms-status', 'saudi'] },
];

const ENARA_TEAM: GroupSpec[] = [
  { ids: ['dashboard'] },
  { title: 'Schools', ids: ['institutions', 'contracts', 'lms-onboarding', 'parents-admin'] },
  { title: 'Money', ids: ['revenue', 'financials', 'roi', 'credits', 'credit-management'] },
  { title: 'Platform', ids: ['health', 'audit', 'integrations', 'lms', 'live-avatars', 'avatar-characters'] },
  { title: 'Learning data', ids: ['school-insights', 'class-insights', 'learning-objectives', 'learning-events', 'method-compare'] },
];

/** Puts the items into the role's groups, in the groups' order. An item no group names goes under "More",
 *  so a page added to the classic menu later never disappears from the new one. */
export function groupNav(items: NavItem[], who: 'school-staff' | 'enara-team'): NavGroup[] {
  const specs = who === 'enara-team' ? ENARA_TEAM : SCHOOL_STAFF;
  const byId = new Map(items.map((i) => [i.id, i]));
  const used = new Set<string>();
  const groups: NavGroup[] = [];
  for (const spec of specs) {
    const groupItems = spec.ids.flatMap((id) => {
      const item = byId.get(id);
      if (!item || used.has(id)) return [];
      used.add(id);
      return [item];
    });
    if (groupItems.length) groups.push({ title: spec.title, items: groupItems });
  }
  const rest = items.filter((i) => !used.has(i.id));
  if (rest.length) groups.push({ title: 'More', items: rest });
  return groups;
}

/** Nav items whose label contains every word of the query (case-insensitive). */
export function matchNav(groups: NavGroup[], query: string): Array<NavItem & { group?: string }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.title })))
    .filter((i) => words.every((w) => i.label.toLowerCase().includes(w)));
}

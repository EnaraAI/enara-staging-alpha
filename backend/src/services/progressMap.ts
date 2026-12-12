// Progress map (owner go, 12 Dec 2026; docs/lms/PLAN_PROGRESS_MAP.md). Switch: PARENT_PROGRESS_MAP_ENABLED (default off).
//
// The learner's knowledge map already exists (controllers/learningMastery.controller.ts, GET /api/learning/students/:id/knowledge-map).
// With the switch on:
//   1. each objective also says whether its review is due (objective_retention_states);
//   2. a teacher sees only the objectives of the subjects they teach this student (not the student's other subjects);
//   3. a parent gets a plain view of their own child's map (parents/routes.ts; the link is checked by requireLearner).
// The parts here are pure (no database), so the data-separation rules are tested without one.
export const progressMapEnabled = (): boolean => /^(true|1|yes)$/i.test((process.env.PARENT_PROGRESS_MAP_ENABLED ?? '').trim());

/**
 * The curricula whose objectives this viewer may see for this student. null: no narrowing (the student, an admin of the school).
 * A teacher: only the curricula of the student's classes that this teacher instructs; none of them means nothing to see.
 */
export function viewerCurriculumIds(viewer: { id: string; role: string }, classes: { curriculumId?: string | null; instructorIds?: string[] | null }[]): string[] | null {
  if (viewer.role !== 'teacher') return null;
  const own = classes.filter((c) => (c.instructorIds ?? []).includes(viewer.id)).map((c) => c.curriculumId).filter((id): id is string => Boolean(id));
  return [...new Set(own)];
}

/** Whether an objective's review is due now (a scheduled review whose time has come). */
export function reviewDue(state: { scheduled?: boolean; nextReviewAt?: Date | string | null } | undefined, now: Date = new Date()): boolean {
  if (!state?.scheduled || !state.nextReviewAt) return false;
  return new Date(state.nextReviewAt).getTime() <= now.getTime();
}

export type ParentSkillState = 'mastered' | 'learning' | 'not_started';
const PARENT_STATE: Record<string, ParentSkillState> = { mastered: 'mastered', proficient: 'mastered', developing: 'learning', emerging: 'learning', not_assessed: 'not_started' };

export interface MapObjective {
  id: string;
  title: string;
  translations?: unknown;
  curriculumId: string;
  masteryStatus: string;
  reviewDue?: boolean;
  [key: string]: unknown;
}
export interface ParentSubject {
  curriculumId: string;
  name: string;
  counts: Record<ParentSkillState, number> & { reviewDue: number };
  skills: { id: string; title: string; translations?: unknown; state: ParentSkillState; reviewDue: boolean }[];
}

/**
 * What a parent sees: per subject, each skill as mastered / learning / not started, and whether a review is due. Nothing else
 * leaves this function: no scores or estimates, no evidence, no codes, no other ids (an allow-list, so a new field on the map
 * never reaches parents by accident).
 */
export function parentMapView(objectives: MapObjective[], subjectNames: Map<string, string>): { subjects: ParentSubject[]; totals: ParentSubject['counts'] } {
  const subjects = new Map<string, ParentSubject>();
  const totals = { mastered: 0, learning: 0, not_started: 0, reviewDue: 0 };
  for (const o of objectives) {
    let s = subjects.get(o.curriculumId);
    if (!s) {
      s = { curriculumId: o.curriculumId, name: subjectNames.get(o.curriculumId) ?? '', counts: { mastered: 0, learning: 0, not_started: 0, reviewDue: 0 }, skills: [] };
      subjects.set(o.curriculumId, s);
    }
    const state = PARENT_STATE[o.masteryStatus] ?? 'not_started';
    const due = o.reviewDue === true;
    s.skills.push({ id: o.id, title: o.title, ...(o.translations ? { translations: o.translations } : {}), state, reviewDue: due });
    s.counts[state] += 1; totals[state] += 1;
    if (due) { s.counts.reviewDue += 1; totals.reviewDue += 1; }
  }
  return { subjects: [...subjects.values()], totals };
}

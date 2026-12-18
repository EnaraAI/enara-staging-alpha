// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md): the registry of outcome lists ("frameworks"). ENARA teaches many curricula, so an
// objective is linked to the outcomes of ITS OWN curriculum's list. Each list has a key, a name, a source (official, official-draft,
// or extracted from the curriculum by a later AI step), a status, the language its outcomes are written in, and a loader that returns
// its outcomes as { code, text, passage, subject, level }. passage is what is embedded; text is what the AI is shown.
//
// Registered today: nafs2026 (Saudi NAFS 2026, the existing catalogue) and cefr (the ENARA CEFR outcome bank for English, A1-A2,
// itself marked DRAFT). eg-national is listed with no outcomes yet (its seed files are empty and unverified), so Egyptian objectives
// wait for it. A new list (eg-national once filled, ap-biology, igcse-physics, Saudi subjects outside NAFS, lists extracted from a
// curriculum) plugs in with registerFramework(); the picker (pick.ts) routes to a list as soon as it has outcomes for the subject and
// level, and otherwise reports the objective as waiting with no_list_yet:<curriculum>:<subject>.
import { NAFS_CATALOGUE } from '../../saudi/nafs/outcomes2026';
import { loadOutcomes } from '../../parents/levels';
import { OUTCOME_FRAMEWORK } from '../../models/OutcomeLink';

export interface FrameworkOutcome {
  code: string;
  /** The outcome statement (shown to the AI). */
  text: string;
  /** What is embedded: the statement plus anything that sharpens it (NAFS indicators, the CEFR skill). */
  passage: string;
  /** The list's own subject key (nafs2026: reading | math | science; cefr: english). */
  subject: string;
  /** The list's own level (nafs2026: the grade "3" | "6" | "9"; cefr: "A1" | "A2"). */
  level: string;
}

export type FrameworkSource = 'official' | 'official-draft' | 'extracted';
export type FrameworkStatus = 'active' | 'draft' | 'empty';

export interface FrameworkDef {
  key: string;
  name: string;
  source: FrameworkSource;
  status: FrameworkStatus;
  /** The language the outcomes are written in; the objective is compared in this language when it has it. */
  language: 'ar' | 'en';
  /** How the AI prompt names the list ("official Saudi NAFS 2026 learning outcomes"). */
  aiLabel: string;
  /** Where the list comes from (a document in the repo, or the curriculum it was extracted from). */
  document: string;
  load: () => FrameworkOutcome[];
}

export const NAFS_KEY = OUTCOME_FRAMEWORK; // 'nafs2026', unchanged so existing links and decisions stay valid
export const CEFR_KEY = 'cefr';
export const CEFR_LEVELS = ['Pre-A1', 'A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

function loadNafs(): FrameworkOutcome[] {
  return NAFS_CATALOGUE.flatMap((s) => s.grades.flatMap((g) => g.branches.flatMap((b) => b.subBranches.flatMap((sb) => sb.outcomes.map((o) => ({
    code: o.code, text: o.text, passage: [o.text, ...o.indicators].join(' '), subject: s.key, level: String(g.grade),
  }))))));
}

/** The ENARA CEFR outcome bank (data/outcomes/outcomes.json): every record (course, form and lesson grain), subject english. */
export function loadCefr(): FrameworkOutcome[] {
  return loadOutcomes()
    .filter((o) => o.id && o.statement && (CEFR_LEVELS as readonly string[]).includes(o.cefr))
    .map((o) => ({ code: o.id, text: o.statement, passage: `${o.skill ? `${o.skill}: ` : ''}${o.statement}`, subject: 'english', level: o.cefr }));
}

const BUILT_IN: FrameworkDef[] = [
  {
    key: NAFS_KEY, name: 'NAFS 2026 (Saudi national assessment outcomes)', source: 'official', status: 'active', language: 'ar',
    aiLabel: 'official Saudi NAFS 2026 learning outcomes', document: 'ETEC NAFS 2026 outcomes (backend/src/saudi/nafs/outcomes2026.ts)', load: loadNafs,
  },
  {
    key: CEFR_KEY, name: 'CEFR (ENARA English outcome bank)', source: 'official-draft', status: 'draft', language: 'en',
    aiLabel: 'CEFR-based English learning outcomes (ENARA outcome bank, based on the CEFR Companion Volume)',
    document: 'data/outcomes/outcomes.json (A1-A2, marked DRAFT, not yet reviewed)', load: loadCefr,
  },
  {
    key: 'eg-national', name: 'Egyptian national curriculum', source: 'official', status: 'empty', language: 'ar',
    aiLabel: 'official Egyptian national curriculum learning outcomes', document: 'data/curricula/eg-national (unverified, no outcomes yet)', load: () => [],
  },
];

const registry = new Map<string, FrameworkDef>(BUILT_IN.map((f) => [f.key, f]));
const cache = new Map<string, FrameworkOutcome[]>();

/** Adds or replaces a list (later: eg-national once filled, ap-biology, igcse-physics, lists extracted from a curriculum). */
export function registerFramework(def: FrameworkDef): void { registry.set(def.key, def); cache.delete(def.key); }
/** Tests only: back to the built-in lists. */
export function resetFrameworksForTests(): void { registry.clear(); cache.clear(); for (const f of BUILT_IN) registry.set(f.key, f); }

export const listFrameworks = (): FrameworkDef[] => [...registry.values()];
export const getFramework = (key: string): FrameworkDef | undefined => registry.get(key);
export const frameworkKeys = (): string[] => [...registry.keys()];

/** Every outcome of a list (loaded once). */
export function frameworkOutcomes(key: string): FrameworkOutcome[] {
  const def = registry.get(key);
  if (!def) return [];
  if (!cache.has(key)) cache.set(key, def.load());
  return cache.get(key)!;
}

/** The outcomes of one subject and level of a list; with no level, every level of the subject. */
export function outcomesOf(key: string, subject: string, level?: string | null): FrameworkOutcome[] {
  return frameworkOutcomes(key).filter((o) => o.subject === subject && (level == null || o.level === level));
}
export const hasOutcomes = (key: string, subject: string, level?: string | null): boolean => outcomesOf(key, subject, level).length > 0;

/** A short summary per list for the report: outcomes, subjects and levels. */
export function frameworkSummary(def: FrameworkDef) {
  const os = frameworkOutcomes(def.key);
  const levels: Record<string, number> = {};
  for (const o of os) { const k = `${o.subject}:${o.level}`; levels[k] = (levels[k] ?? 0) + 1; }
  return { key: def.key, name: def.name, source: def.source, status: def.status, language: def.language, document: def.document, outcomes: os.length, bySubjectLevel: levels };
}

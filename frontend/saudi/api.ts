import { apiRequest } from '../services/apiService';

// Saudi pack API (/api/sa; backend/src/saudi). Every call 404s while the pack is off for the school.
export type SaFeature = 'pack' | 'import' | 'analysis' | 'spec' | 'lessons' | 'parents' | 'behaviour' | 'portfolio' | 'timesaved' | 'curriculum' | 'nafs';
export type PlanKind = 'remedial' | 'reinforcement' | 'enrichment';
export interface SaStatus { school: { id: string; name: string; logoDataUrl: string | null }; features: Record<SaFeature, boolean>; role: string }
export interface SaComponent { key: string; label: string; weight: number }
export interface SaDistribution { category: 'math_science' | 'arabic_languages' | 'islamic' | 'social' | 'arts_life' | 'digital' | 'secondary_science' | 'formative'; label: string; components: SaComponent[] }
export interface SaLevel { key: string; label: string; min: number; plan: PlanKind; symbol?: string }
export interface SaBand { key: string; label: string; symbol: string; min: number }
// PR 10: where each default comes from.
export interface SaSource { status: 'official' | 'mixed' | 'enara' | 'unverified'; verified: boolean; note: string; refs: { title: string; edition: string; part?: string; url?: string }[]; contradiction?: string }
export interface SaMasteryLevel { key: string; label: string; min: number; mastered: boolean }
export interface SaConfig {
  country: 'SA'; academicYear: string; semesters: { key: string; name: string }[]; passMark: number; conditionalPercent: number; markDistribution: SaDistribution[];
  subjects: { name: string; category: SaDistribution['category'] }[]; earlyGrades: { grades: number[]; masteredLabel: string; notMasteredLabel: string };
  primaryMasteryLevels: SaMasteryLevel[]; classificationLevels: SaLevel[]; secondaryBands: SaBand[]; logoDataUrl?: string; updatedAt?: string; updatedBy?: string;
  lessonTemplate: { key: string; label: string; hidden: boolean; custom?: boolean }[];
  portfolioElements: { key: string; label: string; weight: number }[];
  timeBaselines: { task: string; label: string; minutes: number }[];
  behaviour: { baseLabel: string; baseMax: number; distinguishedLabel: string; distinguishedMax: number; followUpPoints: number; positivePoints: number; counsellorIds: string[] };
}
export interface SaConfigResponse {
  config: SaConfig; saved: boolean; canEdit: boolean; defaults: SaConfig; planLabels: Record<PlanKind, string>;
  sources: Record<'semesters' | 'markDistribution' | 'passRules' | 'primaryMasteryLevels' | 'classificationLevels' | 'secondaryBands' | 'lessonTemplate' | 'behaviour' | 'portfolioElements' | 'portfolioEvidence' | 'noorColumns' | 'timeBaselines', SaSource> & { editable: string };
  madrasatiLessonKeys: string[];
}

export const saStatus = () => apiRequest<SaStatus>('GET', '/api/sa/status');
export const saConfig = () => apiRequest<SaConfigResponse>('GET', '/api/sa/config');
export const saSaveConfig = (config: SaConfig) => apiRequest<{ config: SaConfig }>('PUT', '/api/sa/config', { config });

// PR 1: Noor / Madrasati import.
export type ImportSource = 'noor' | 'madrasati';
export interface ImportRequest { source: ImportSource; subject: string; semester: string; file: string; fileName: string; sheet?: string; mapping?: Record<number, string> }
export interface ImportPreviewRow { row: number; status: 'imported' | 'unmatched' | 'skipped' | 'unchanged'; reason: string | null; fileName: string | null; studentId: string | null; studentName: string | null; className: string | null; matchedBy: string | null; values: Record<string, number> }
export interface ImportPreview {
  source: ImportSource; subject: string; semester: string; sheet: string; sheets: string[]; headerRows: string[][];
  columns: { index: number; header: string; field: string; auto: string }[]; fields: { key: string; label: string; transient: boolean }[];
  mappingProblems: string[]; counts: { rows: number; matched: number; unmatched: number; skipped: number }; ledgerOn: boolean; rows: ImportPreviewRow[];
}
export interface ImportSummary { id: string; source: ImportSource; subject: string; semester: string; fileName: string; counts: { rows: number; matched: number; unmatched: number; ledgerEntries: number; unchanged: number }; createdAt: string }
export const saImportPreview = (r: ImportRequest) => apiRequest<ImportPreview>('POST', '/api/sa/import/preview', r);
export const saImportConfirm = (r: ImportRequest) => apiRequest<{ importId: string; counts: ImportSummary['counts'] }>('POST', '/api/sa/import/confirm', r);
export const saImports = () => apiRequest<{ imports: ImportSummary[] }>('GET', '/api/sa/import');

// PR 2: test analysis and group plans.
export interface PlanContent { title: string; goals: string[]; activities: { title: string; description: string; duration: string }[]; strategies: string[]; resources: string[]; followUp: string; timeline: string }
export interface GroupPlan { id: string; kind: PlanKind; status: 'draft' | 'approved'; content: PlanContent; draftedBy: 'ai' | 'template'; approvedAt: string | null; errorsWritten: number | null; updatedAt?: string | null }
export interface Analysis {
  school: { name: string; logoDataUrl: string | null }; test: { id: string; title: string; subject: string; questions: number };
  classId: string; classes: { id: string; name: string }[];
  summary: { students: number; average: number | null; passMark: number; passed: number; passPct: number; masteredMin: number };
  objectives: { id: string; code: string; title: string; questions: number; mastery: number; masteredStudents: number; masteredPct: number }[];
  missedSkills: { objectiveId: string; title: string; mastery: number }[];
  questions: { id: string; text: string; topic: string; objectiveId: string | null; bloom: number | null; correctPct: number }[];
  bloom: { level: number; label: string; questions: number; correctPct: number | null }[];
  levels: { key: string; label: string; min: number; plan: PlanKind; count: number; pct: number }[];
  groups: { kind: PlanKind; label: string; levels: string[]; count: number; pct: number; averageScore: number | null; students: { id: string; name: string; className: string; score: number; level: string }[]; missed: { objectiveId: string; title: string; mastery: number }[]; plan: (Omit<GroupPlan, 'kind'> & { kind?: PlanKind }) | null }[];
  students: { id: string; name: string; className: string; score: number; level: string; plan: PlanKind }[];
  levelsNote: string;
}
export const saTests = () => apiRequest<{ tests: { id: string; title: string; subject: string; results: number; classes: { id: string; name: string }[] }[] }>('GET', '/api/sa/analysis');
export const saAnalysis = (id: string, classId = 'all') => apiRequest<Analysis>('GET', `/api/sa/analysis/${encodeURIComponent(id)}?classId=${encodeURIComponent(classId)}`);
export const saDraftPlan = (id: string, classId: string, kind: PlanKind) => apiRequest<GroupPlan & { notice?: string | null }>('POST', `/api/sa/analysis/${encodeURIComponent(id)}/plans`, { classId, kind });
export const saSavePlan = (planId: string, content: PlanContent) => apiRequest<GroupPlan>('PUT', `/api/sa/plans/${encodeURIComponent(planId)}`, { content });
export const saApprovePlan = (planId: string) => apiRequest<GroupPlan>('POST', `/api/sa/plans/${encodeURIComponent(planId)}/approve`, {});

// PR 3: table of specifications.
export interface SpecInput { title: string; curriculumId: string; totalItems: number; topics: { objectiveId: string; weight: number }[]; levels: { level: number; weight: number }[] }
export interface SpecPreview {
  title: string; subject: string; curriculumId: string; totalItems: number; topics: { objectiveId: string; title: string; weight: number }[]; levels: { level: number; weight: number }[];
  labels: { level: number; label: string }[]; available: number[][]; warnings: string[];
  table: { cells: { objectiveId: string; level: number; items: number; exact: number }[][]; rowTotals: number[]; colTotals: number[]; total: number; topicPct: number[]; levelPct: number[] };
}
export interface SpecSummary { id: string; title: string; subject: string; curriculumId: string; totalItems: number; topics: { objectiveId: string; title: string; weight: number }[]; levels: { level: number; weight: number }[]; assessmentId: string | null; build: { at: string; filled: number; total: number; aiAdded: number; coveragePct: number; warnings: string[] } | null }
export interface SpecDetail extends SpecPreview { spec: SpecSummary; test: { id: string; title: string; lifecycle: string; questions: { id: string; text: string; type: string; options: string[]; objectiveId: string | null; level: number | null; source: string | null }[] } | null }
export const saSpecOptions = () => apiRequest<{ levels: { level: number; label: string; weight: number }[]; subjects: { curriculumId: string; name: string; topics: { objectiveId: string; title: string; weight: number }[] }[]; note: string }>('GET', '/api/sa/spec/options');
export const saSpecPreview = (s: SpecInput) => apiRequest<SpecPreview>('POST', '/api/sa/spec/preview', s);
export const saSpecs = () => apiRequest<{ specs: SpecSummary[] }>('GET', '/api/sa/spec');
export const saSpec = (id: string) => apiRequest<SpecDetail>('GET', `/api/sa/spec/${encodeURIComponent(id)}`);
export const saSaveSpec = (s: SpecInput, id?: string) => apiRequest<SpecSummary>(id ? 'PUT' : 'POST', id ? `/api/sa/spec/${encodeURIComponent(id)}` : '/api/sa/spec', s);
export const saBuildSpec = (id: string, useAi: boolean) => apiRequest<{ assessmentId: string; filled: number; total: number; aiAdded: number; coveragePct: number; warnings: string[] }>('POST', `/api/sa/spec/${encodeURIComponent(id)}/build`, { useAi });

// PR 4: lesson plans on the school's template.
export interface LessonField { key: string; label: string; hidden: boolean }
export interface LessonView { id: string; title: string; curriculumId: string; lessonId: string | null; objectiveIds: string[]; durationMinutes: number; learnerLevel: string; status: string; version: number; specId: string | null; sections: { key: string; label: string; content: string }[] }
export const saLessonOptions = () => apiRequest<{ fields: LessonField[]; note: string; subjects: { curriculumId: string; name: string; lessons: { id: string; title: string }[]; objectives: { id: string; title: string; lessonIds: string[] }[]; specs: { id: string; title: string; objectiveIds: string[] }[] }[] }>('GET', '/api/sa/lessons/options');
export const saLessons = () => apiRequest<{ lessons: { id: string; title: string; curriculumId: string; status: string; version: number; updatedAt: string }[] }>('GET', '/api/sa/lessons');
export const saCreateLesson = (b: { curriculumId: string; title: string; lessonId?: string; specId?: string; className?: string; durationMinutes?: number }) => apiRequest<LessonView>('POST', '/api/sa/lessons', b);
export const saLesson = (id: string) => apiRequest<{ lesson: LessonView; subject: string; lessonTitle: string | null; objectives: { id: string; code: string; title: string }[]; note: string }>('GET', `/api/sa/lessons/${encodeURIComponent(id)}`);
export const saUpdateLesson = (id: string, b: { title?: string; className?: string; durationMinutes?: number; sections?: { key: string; content: string }[] }) => apiRequest<LessonView>('PUT', `/api/sa/lessons/${encodeURIComponent(id)}`, b);
export const saSaveLesson = (id: string) => apiRequest<LessonView>('POST', `/api/sa/lessons/${encodeURIComponent(id)}/save`, {});

// PR 5: the parent report.
export interface ParentReportData {
  school: { name: string; logoDataUrl: string | null }; student: { firstName: string; name: string; grade: string; className: string }; period: { from: string; to: string };
  strengths: { objectiveId: string; title: string; pct: number }[]; support: { objectiveId: string; title: string; pct: number | null; fromPlan: boolean }[];
  recommendations: { do: string; why: string; say: string }[]; results: { title: string; subject: string; score: number | null; level: string | null }[];
  attendance: { days: number; present: number; absent: number; late: number; excused: number } | null; behaviour: Record<string, unknown> | null;
}
export const saParentStudents = () => apiRequest<{ students: { id: string; name: string; grade: string; className: string }[] }>('GET', '/api/sa/parent-report');
export const saParentReport = (id: string) => apiRequest<{ report: ParentReportData; share: { message: string; hasPhone: boolean; days: number } }>('GET', `/api/sa/parent-report/${encodeURIComponent(id)}`);
export const saShareReport = (id: string, message: string) => apiRequest<{ url: string; whatsapp: string; whatsappApp: string; hasPhone: boolean; expiresAt: string }>('POST', `/api/sa/parent-report/${encodeURIComponent(id)}/share`, { message });

// PR 6: behaviour notes.
export interface BehaviourCatalog { types: { key: string; kind: 'positive' | 'followUp'; label: string; area: string }[]; settings: Omit<SaConfig['behaviour'], 'counsellorIds'>; note: string; wholeSchool: boolean; canWrite: boolean }
export interface BehaviourMark { positive: number; followUp: number; base: number; distinguished: number; mark: number; max: number }
export interface BehaviourReport { period: { from: string; to: string }; wholeSchool: boolean; classes: string[]; settings: SaConfig['behaviour']; note: string; rows: { id: string; name: string; className: string; academic: { tests: number; average: number | null; level: string | null }; behaviour: BehaviourMark }[] }
export const saBehaviourCatalog = () => apiRequest<BehaviourCatalog>('GET', '/api/sa/behaviour/catalog');
export const saAddNote = (b: { studentId: string; type: string; comment?: string }) => apiRequest<{ id: string; label: string }>('POST', '/api/sa/behaviour/notes', b);
export const saDeleteNote = (id: string) => apiRequest('DELETE', `/api/sa/behaviour/notes/${encodeURIComponent(id)}`);
export const saStudentBehaviour = (id: string) => apiRequest<{ mark: BehaviourMark; notes: { id: string; kind: string; label: string; comment: string | null; date: string; teacher: string; mine: boolean }[] }>('GET', `/api/sa/behaviour/students/${encodeURIComponent(id)}`);
export const saBehaviourReport = (q: { from?: string; to?: string; classId?: string }) => apiRequest<BehaviourReport>('GET', `/api/sa/behaviour/report?${new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString()}`);
export const saBehaviourStudents = () => apiRequest<{ students: { id: string; name: string; grade: string; className: string }[] }>('GET', '/api/sa/behaviour/students');
export const saStaff = () => apiRequest<{ staff: { id: string; name: string; role: string }[] }>('GET', '/api/sa/staff');

// PR 7: the teacher performance file.
export interface Portfolio {
  teacher: { id: string; name: string }; period: { from: string; to: string }; note: string; evidenceNote: string; readOnly: boolean;
  elements: { key: string; number: number; label: string; weight: number; auto: { source: string; title: string; date: string; detail?: string }[]; items: { id: string; title: string; note: string; date: string; file: { name: string; mime: string; size: number } | null }[] }[];
}
export const saPortfolio = (teacherId?: string) => apiRequest<Portfolio>('GET', `/api/sa/portfolio${teacherId ? `?teacherId=${encodeURIComponent(teacherId)}` : ''}`);
export const saPortfolioTeachers = () => apiRequest<{ teachers: { id: string; name: string }[] }>('GET', '/api/sa/portfolio/teachers');
export const saAddPortfolioItem = (b: { element: string; title: string; note?: string; date?: string; file?: { name: string; mime: string; data: string } }) => apiRequest<{ id: string }>('POST', '/api/sa/portfolio/items', b);
export const saDeletePortfolioItem = (id: string) => apiRequest('DELETE', `/api/sa/portfolio/items/${encodeURIComponent(id)}`);

// PR 8: time saved.
export interface TimeDashboard {
  month: string; wholeSchool: boolean; note: string; cap: number; totals: { done: number; minutesInEnara: number; savedMinutes: number };
  tasks: { task: string; label: string; baseline: number; done: number; averageMinutes: number | null; savedMinutes: number }[];
  teachers: { id: string; name: string; done: number; minutesInEnara: number; savedMinutes: number }[];
  survey: { question: string; answers: number; averageHoursPerWeek: number | null; byOption: { key: string; label: string; count: number }[] };
}
export const saTimeDashboard = (month: string) => apiRequest<TimeDashboard>('GET', `/api/sa/time/dashboard?month=${encodeURIComponent(month)}`);
export const saTimeSurvey = () => apiRequest<{ due: boolean; month: string; question: string; options: { key: string; label: string; hours: number }[]; answered: string | null }>('GET', '/api/sa/time/survey');
export const saAnswerSurvey = (answer: string) => apiRequest('POST', '/api/sa/time/survey', { answer });

/** The message of a failed call (the server's Arabic validation message when there is one). */
export function errorText(e: unknown): string {
  const m = (e as { message?: string })?.message;
  return m && m.length < 300 ? m : 'تعذّر إكمال الطلب. حاول مرة أخرى.';
}

// PR 11: the school's textbook structure.
export type BookLesson = { n?: number; title: string; code?: string; pageFrom?: number; pageTo?: number; lessonIds?: string[] };
export type BookUnit = { n?: number; title: string; code?: string; lessons: BookLesson[] };
export type Book = { id: string; grade: number; semester: number; subject: string; subjectName: string; edition: string; curriculumId: string | null; status: 'draft' | 'confirmed'; source: string; units: BookUnit[]; lessons: number; unitCount?: number };
export type BookList = { books: Book[]; curricula: { id: string; name: string; lessons: { id: string; title: string }[] }[]; codeNote: string; contentNote: string; framework: string };
export const saBooks = () => apiRequest<BookList>('GET', '/api/sa/curriculum');
export const saBook = (id: string) => apiRequest<Book>('GET', `/api/sa/curriculum/${encodeURIComponent(id)}`);
export const saSaveBook = (b: Record<string, unknown>) => apiRequest<Book>('POST', '/api/sa/curriculum', b);
export const saConfirmBook = (id: string) => apiRequest<Book & { objectivesTagged: number }>('POST', `/api/sa/curriculum/${encodeURIComponent(id)}/confirm`, {});
export const saDraftToc = (text: string, useAi: boolean) => apiRequest<{ units: BookUnit[]; draftedBy: 'ai' | 'parser'; notice: string | null }>('POST', '/api/sa/curriculum/toc', { text, useAi });

// PR 12 / PR 13: NAFS-style practice («تدريب على نمط نافس — ليست أسئلة رسمية»), on the official 2026 outcomes.
export type NafsItem = { id: string; grade: number; subject: string; subjectLabel: string; branch: string; branchLabel: string; subBranch: string; subBranchLabel: string; outcome: string | null; outcomeText: string | null;
  bloom: number; bloomLabel: string; nafsLevel: string; stem: string; passage: string; image: { url: string; alt: string } | null; options: string[]; answerIndex: number; explanation: string; status: 'draft' | 'approved' | 'rejected';
  checks: { ok: boolean; problems: string[]; warnings: string[]; similarity: { official: number; bank: number } }; draftedBy: string; label: string | null;
  judge: { score: number | null; pass: boolean; reasons: string[]; keyAgrees: boolean | null; correctCount: number | null; outcomeScore: number | null; rubricScore: number | null; rubricIssues: string[]; attempts: number; flagged: boolean; judged: boolean; label: string } | null };
export type NafsOutcomeDef = { code: string; text: string; indicators: string[] };
export type NafsFormDist = { items: number; officialQuestions: number; fullLength: boolean; label: string; note: string | null; mapping: string; forms: { id: string; title: string; items: number }[]; branches: { code: string; n: number; share: number }[]; subBranches: { code: string; n: number; share: number }[]; outcomes: { code: string; n: number; share: number }[]; cognitiveLevels: string };
export type NafsSubjectDef = { key: string; label: string; domainCode: number; questions: number; outcomeCount: number; indicatorCount: number; levels: string[]; formDistribution: NafsFormDist;
  branches: { code: string; name: string; printedHeading: string | null; share: { outcomes: number; share: number; notionalItems: number }; subBranches: { code: string; name: string; named: boolean; printedHeading: string | null; note: string | null; outcomes: NafsOutcomeDef[] }[] }[] };
export type NafsOptions = { disclaimer: string; aiDraftLabel: string; source: { title: string; issuer: string; edition: string; date: string; url: string }; counts: { outcomes: number; indicators: number };
  countsSource: { title: string; edition: string; url: string }; formatNote: string; shareLabel: string; quirks: string[]; readinessNote: string; teacherNote: string; gradeNote: string;
  officialForms: { title: string; note: string; page: string; forms: { grade: number; form: string; lang: string; url: string }[]; guide: { title: string; edition: string; url: string } };
  officialSource: string; grades: { grade: number; subjects: NafsSubjectDef[] }[]; blooms: { level: number; label: string }[]; curricula: { id: string; name: string }[]; classes: { id: string; name: string }[]; canWrite: boolean };
export type NafsReadinessCell = { pct: number | null; answered: number; level: string | null; label: string };
export type NafsReadiness = { disclaimer: string; note: string; classId: string; classes: { id: string; name: string }[];
  rows: (NafsReadinessCell & { key: string; kind: 'branch' | 'subBranch' | 'outcome'; subject: string; grade: number; code: string; name: string; parent: string | null })[];
  domains: { key: string; subject: string; label: string; code: string }[];
  students: { id: string; name: string; classId: string | null; domains: (NafsReadinessCell & { domain: string })[]; detail: (NafsReadinessCell & { key: string })[] }[] };
export type NafsBalance = { n: number; officialQuestions: number; ids: string[]; plan: { branch: string; name: string; share: number; want: number; got: number }[]; label: string; basis: 'forms' | 'outcomes' };
export type NafsOfficialItem = { id: string; n: number; grade: number; subject: string; subjectLabel: string; lang: 'ar' | 'en'; source: { label: string; title: string; year: number; url: string; page: number };
  stem: string; options: string[]; answerIndex: number | null; image: string; figure: boolean; textStatus: 'clean' | 'image'; passage: { text: string; image: string } | null;
  branch: string | null; branchLabel: string | null; subBranch: string | null; subBranchLabel: string | null; outcome: string | null; outcomeText: string | null; mapping: string; mappingNote: string; usable: boolean; imageOnly: boolean };
export const saNafsOfficial = (grade: number, subject: string, lang: string) => apiRequest<{ label: string; forms: { id: string; title: string; year: number; url: string; grade: number; form: string; lang: string; items: number }[]; items: NafsOfficialItem[] }>('GET', `/api/sa/nafs/official?grade=${grade}&subject=${encodeURIComponent(subject)}&lang=${lang}`);
export const saNafsOptions = () => apiRequest<NafsOptions>('GET', '/api/sa/nafs/options');
export const saNafsItems = (q: { grade?: number; subject?: string; status?: string; outcome?: string }) => apiRequest<{ items: NafsItem[]; disclaimer: string }>('GET', `/api/sa/nafs/items?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString()}`);
export const saNafsGenerate = (b: { outcome: string; bloom: number; count: number }) => apiRequest<{ items: NafsItem[]; notice: string | null }>('POST', '/api/sa/nafs/items/generate', b);
export const saNafsSave = (b: Record<string, unknown>, id?: string) => apiRequest<NafsItem>(id ? 'PUT' : 'POST', id ? `/api/sa/nafs/items/${encodeURIComponent(id)}` : '/api/sa/nafs/items', b);
export const saNafsItemImage = (id: string, file: File, alt: string) => { const f = new FormData(); f.append('alt', alt); f.append('image', file); return apiRequest<NafsItem>('POST', `/api/sa/nafs/items/${encodeURIComponent(id)}/image`, f); };
export const saNafsItemImageRemove = (id: string) => apiRequest<NafsItem>('DELETE', `/api/sa/nafs/items/${encodeURIComponent(id)}/image`);
export const saNafsReview = (id: string, decision: 'approve' | 'reject') => apiRequest<NafsItem>('POST', `/api/sa/nafs/items/${encodeURIComponent(id)}/review`, { decision });
export const saNafsBalance = (grade: number, subject: string, n: number, official = false) => apiRequest<NafsBalance>('GET', `/api/sa/nafs/balance?grade=${grade}&subject=${encodeURIComponent(subject)}&n=${n}&official=${official}`);
export const saNafsPractice = (b: { itemIds: string[]; curriculumId: string }) => apiRequest<{ assessmentId: string; title: string; questions: number; official: number }>('POST', '/api/sa/nafs/practice', b);
export const saNafsReadiness = (classId: string) => apiRequest<NafsReadiness>('GET', `/api/sa/nafs/readiness?classId=${encodeURIComponent(classId)}`);

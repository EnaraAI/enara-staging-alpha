import type { FlagStrength } from './models';
import { RULES, type RulesConfig } from './rules.config';
import type { AttemptSummary } from './summary';

// Exam integrity, step 2: the rule-based flags (docs/lms/ANTI_CHEAT.md). Pure functions: each takes the facts about one attempt
// and returns a flag (type, strength, score, reason in فصحى and English, evidence) or null. Loading the facts and raising the flags
// is runRules.ts. Every number comes from rules.config.ts. A rule with too little data to judge returns null.

export interface RuleQuestion { id: string; type?: string; objectiveIds?: string[]; difficulty?: number | null; cognitiveLevel?: number | null }
export interface RuleAnswer { questionId: string; correct: boolean }
/** The student's level on one objective BEFORE this test. */
export interface PriorLevel { objectiveId: string; source: 'kt' | 'mastery'; weak: boolean; veryWeak: boolean; p?: number | null; status?: string | null; evidence: number }
/** Classmates' results on each question of the same test (this student left out). */
export interface PeerQuestion { answers: number; correct: number; times: number[] }
export type Peers = Record<string, PeerQuestion>;

export interface RuleFlag {
  type: 'weak_but_correct' | 'score_jump' | 'speed' | 'tab_leave' | 'paste';
  strength: FlagStrength;
  score: number;
  reason: { ar: string; en: string };
  evidence: Record<string, unknown>;
}

// ---------- words (Arabic number agreement; English plurals)

type Case = 'nom' | 'gen';
/** An Arabic counted noun: 1 and 2 have their own forms; 3-10 the plural; 11 and up the singular accusative. */
function countAr(n: number, f: { one: string; two: { nom: string; gen: string }; few: string; many: string }, c: Case = 'gen'): string {
  if (n === 1) return f.one;
  if (n === 2) return f.two[c];
  if (n >= 3 && n <= 10) return `${n} ${f.few}`;
  return `${n} ${f.many}`;
}
const questionsAr = (n: number) => countAr(n, { one: 'سؤالٍ صعبٍ واحد', two: { nom: 'سؤالان صعبان', gen: 'سؤالين صعبين' }, few: 'أسئلةٍ صعبة', many: 'سؤالًا صعبًا' });
const timesAr = (n: number) => countAr(n, { one: 'مرةً واحدة', two: { nom: 'مرتين', gen: 'مرتين' }, few: 'مرات', many: 'مرةً' });
const answersAr = (n: number) => countAr(n, { one: 'إجابةٍ مكتوبة واحدة', two: { nom: 'إجابتان مكتوبتان', gen: 'إجابتين مكتوبتين' }, few: 'إجاباتٍ مكتوبة', many: 'إجابةً مكتوبة' });
const secondsAr = (n: number, c: Case) => countAr(n, { one: 'ثانية واحدة', two: { nom: 'ثانيتان', gen: 'ثانيتين' }, few: 'ثوانٍ', many: 'ثانية' }, c);
const minutesAr = (n: number, c: Case) => countAr(n, { one: 'دقيقة واحدة', two: { nom: 'دقيقتان', gen: 'دقيقتين' }, few: 'دقائق', many: 'دقيقة' }, c);
/** "آخر 4 اختبارات" */
function lastTestsAr(n: number): string {
  if (n === 1) return 'آخر اختبار';
  if (n === 2) return 'آخر اختبارين';
  return n <= 10 ? `آخر ${n} اختبارات` : `آخر ${n} اختبارًا`;
}
/** "في هدفٍ كان مستواه فيه" / "في هدفين ... فيهما" / "في 3 أهداف ... فيها" */
function objectivesAr(n: number): string {
  if (n === 1) return 'في هدفٍ كان مستواه فيه';
  if (n === 2) return 'في هدفين كان مستواه فيهما';
  return n <= 10 ? `في ${n} أهداف كان مستواه فيها` : `في ${n} هدفًا كان مستواه فيها`;
}
export function durationAr(ms: number, c: Case = 'gen'): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (!m) return secondsAr(s, c);
  if (!s) return minutesAr(m, c);
  return `${minutesAr(m, c)} و${secondsAr(s, c)}`;
}
export function durationEn(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m ? (s ? `${m} min ${s} s` : `${m} min`) : `${s} s`;
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const round = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const strengthOf = (points: number, t: { medium: number; high: number }): FlagStrength => (points >= t.high ? 'high' : points >= t.medium ? 'medium' : 'low');
const scoreOf = (points: number, high: number) => round(Math.min(1, points / (high * 1.5)), 2);

// ---------- hard questions

export function hardness(q: RuleQuestion, peer: PeerQuestion | undefined, cfg: RulesConfig['hard'] = RULES.hard): string[] {
  const why: string[] = [];
  if (typeof q.difficulty === 'number' && q.difficulty >= cfg.minDifficulty) why.push('difficulty');
  if (typeof q.cognitiveLevel === 'number' && q.cognitiveLevel >= cfg.minCognitiveLevel) why.push('bloom');
  if (peer && peer.answers >= cfg.minPeers && peer.correct / peer.answers <= cfg.peerCorrectRateAtMost) why.push('classmates');
  return why;
}
const peerRate = (p: PeerQuestion | undefined) => (p && p.answers ? round(p.correct / p.answers, 2) : null);

// ---------- weak_but_correct

export function weakButCorrect(input: { questions: RuleQuestion[]; answers: RuleAnswer[]; levels: PriorLevel[]; peers?: Peers; objectiveTitles?: Record<string, string> }, cfg: RulesConfig = RULES): RuleFlag | null {
  const levels = new Map(input.levels.map((l) => [l.objectiveId, l]));
  const correct = new Set(input.answers.filter((a) => a.correct).map((a) => a.questionId));
  const hits: Record<string, unknown>[] = [];
  let points = 0;
  const objectives = new Set<string>();
  for (const q of input.questions) {
    if (!correct.has(q.id)) continue;
    const hard = hardness(q, input.peers?.[q.id], cfg.hard);
    if (!hard.length) continue;
    // The weakest objective of the question that was weak before the test.
    const weak = (q.objectiveIds ?? []).map((o) => levels.get(o)).filter((l): l is PriorLevel => !!l && l.weak)
      .sort((a, b) => Number(b.veryWeak) - Number(a.veryWeak) || (a.p ?? 1) - (b.p ?? 1))[0];
    if (!weak) continue;
    points += weak.veryWeak ? 2 : 1;
    objectives.add(weak.objectiveId);
    hits.push({
      questionId: q.id, objectiveId: weak.objectiveId, objectiveTitle: input.objectiveTitles?.[weak.objectiveId] ?? null,
      levelBefore: { source: weak.source, p: weak.p ?? null, status: weak.status ?? null, evidence: weak.evidence, veryWeak: weak.veryWeak },
      hard, difficulty: q.difficulty ?? null, cognitiveLevel: q.cognitiveLevel ?? null, classmatesCorrectRate: peerRate(input.peers?.[q.id]),
    });
  }
  if (!hits.length) return null;
  const t = cfg.weakButCorrect.strength;
  return {
    type: 'weak_but_correct',
    strength: strengthOf(points, t),
    score: scoreOf(points, t.high),
    reason: {
      ar: `أجاب إجابةً صحيحة عن ${questionsAr(hits.length)} ${objectivesAr(objectives.size)} قبل الاختبار ضعيفًا.`,
      en: `Answered ${plural(hits.length, 'hard question')} correctly on ${plural(objectives.size, 'objective')} where their level before this test was weak.`,
    },
    evidence: { points, hits },
  };
}

// ---------- score_jump

export function scoreJump(input: { score: number | null | undefined; prior: { attemptId: string; score: number; at: string; title?: string | null }[] }, cfg: RulesConfig = RULES): RuleFlag | null {
  const c = cfg.scoreJump;
  if (typeof input.score !== 'number' || input.score < c.minScore) return null;
  const prior = input.prior.slice(0, c.lookback);
  if (prior.length < c.minPrior) return null;
  const scores = prior.map((p) => p.score);
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length);
  const jump = input.score - mean;
  if (jump < c.jump.low || jump < c.minSdMultiple * sd) return null;
  const strength: FlagStrength = jump >= c.jump.high ? 'high' : jump >= c.jump.medium ? 'medium' : 'low';
  return {
    type: 'score_jump',
    strength,
    score: round(Math.min(1, jump / 100), 2),
    reason: {
      ar: `حصل على ${round(input.score)}٪ في هذا الاختبار، ومتوسطه في ${lastTestsAr(prior.length)} في المادة نفسها ${round(mean)}٪.`,
      en: `Scored ${round(input.score)}% on this test; their average over the last ${plural(prior.length, 'test')} in this subject was ${round(mean)}%.`,
    },
    evidence: { score: input.score, priorMean: round(mean, 1), priorSd: round(sd, 1), jump: round(jump, 1), prior },
  };
}

// ---------- speed

export function speed(input: { questions: RuleQuestion[]; answers: RuleAnswer[]; summary: AttemptSummary | null; peers: Peers }, cfg: RulesConfig = RULES): RuleFlag | null {
  const c = cfg.speed;
  if (!input.summary) return null;
  const times = new Map(input.summary.questions.filter((q) => typeof q.viewToAnswerMs === 'number').map((q) => [q.questionId, q.viewToAnswerMs as number]));
  const correct = new Set(input.answers.filter((a) => a.correct).map((a) => a.questionId));
  const hits: Record<string, unknown>[] = [];
  let points = 0;
  for (const q of input.questions) {
    const t = times.get(q.id);
    if (t === undefined || !correct.has(q.id)) continue;
    const peer = input.peers[q.id];
    const hard = hardness(q, peer, cfg.hard);
    if (!hard.length || !peer || peer.times.length < c.minPeers) continue;
    const own = [...times.entries()].filter(([id]) => id !== q.id).map(([, v]) => v);
    if (own.length < c.minOwnQuestions) continue;
    const classMedian = median(peer.times)!;
    const ownMedian = median(own)!;
    if (!(t <= c.maxShareOfClassMedian * classMedian && t <= c.maxShareOfOwnMedian * ownMedian)) continue;
    points += t < c.implausibleMs ? 2 : 1;
    hits.push({ questionId: q.id, ms: t, classMedianMs: Math.round(classMedian), ownMedianMs: Math.round(ownMedian), classmates: peer.times.length, hard, classmatesCorrectRate: peerRate(peer) });
  }
  if (!hits.length) return null;
  const fastest = [...hits].sort((a, b) => (a.ms as number) - (b.ms as number))[0];
  return {
    type: 'speed',
    strength: strengthOf(points, c.strength),
    score: scoreOf(points, c.strength.high),
    reason: {
      ar: `أجاب إجابةً صحيحة عن ${questionsAr(hits.length)} في وقتٍ أقصر بكثير من وسيط زملائه ومن وقته المعتاد (أسرعها في ${durationAr(fastest.ms as number)}، ووسيط الصف ${durationAr(fastest.classMedianMs as number, 'nom')}).`,
      en: `Answered ${plural(hits.length, 'hard question')} correctly much faster than the class median and their own usual time (fastest ${durationEn(fastest.ms as number)}; class median ${durationEn(fastest.classMedianMs as number)}).`,
    },
    evidence: { points, hits },
  };
}

// ---------- tab_leave

export function tabLeave(summary: AttemptSummary | null, cfg: RulesConfig = RULES): RuleFlag | null {
  const c = cfg.tabLeave;
  if (!summary) return null;
  const periods = summary.periods.filter((p) => p.ms >= c.minLeaveSec * 1000);
  if (!periods.length) return null;
  const leaves = periods.length;
  const awayMs = periods.reduce((n, p) => n + p.ms, 0);
  const longest = Math.max(...periods.map((p) => p.ms));
  const reach = (t: { leaves: number; awaySec: number }) => leaves >= t.leaves || awayMs >= t.awaySec * 1000;
  if (!reach(c.low)) return null;
  const strength: FlagStrength = reach(c.high) ? 'high' : reach(c.medium) ? 'medium' : 'low';
  const byQuestion: Record<string, { leaves: number; awayMs: number }> = {};
  for (const p of periods) {
    const k = p.questionId ?? '_none';
    byQuestion[k] = { leaves: (byQuestion[k]?.leaves ?? 0) + 1, awayMs: (byQuestion[k]?.awayMs ?? 0) + p.ms };
  }
  return {
    type: 'tab_leave',
    strength,
    score: round(Math.min(1, Math.max(leaves / (c.high.leaves * 1.5), awayMs / (c.high.awaySec * 1500))), 2),
    reason: {
      ar: `ابتعد عن صفحة الاختبار (إلى تبويبٍ أو تطبيقٍ أو نافذةٍ أخرى) ${timesAr(leaves)} لمدة ${durationAr(awayMs)} إجمالًا، أطولها ${durationAr(longest, 'nom')}.`,
      en: `Left the test page (another tab, app or window) ${plural(leaves, 'time')} for ${durationEn(awayMs)} in total (longest ${durationEn(longest)}).`,
    },
    evidence: {
      leaves, awayMs, longestMs: longest, hiddenLeaves: periods.filter((p) => p.kind === 'hidden').length, windowLeaves: periods.filter((p) => p.kind === 'blur').length,
      byQuestion, periods: periods.slice(0, 50),
    },
  };
}

// ---------- paste

export function paste(summary: AttemptSummary | null, cfg: RulesConfig = RULES): RuleFlag | null {
  const c = cfg.paste;
  if (!summary) return null;
  const answers = summary.questions.filter((q) => q.pastes > 0 && q.pasteChars >= c.minChars)
    .map((q) => ({ questionId: q.questionId, pastes: q.pastes, pasteChars: q.pasteChars, answerLength: q.answerLength, shareOfAnswer: q.answerLength ? round(Math.min(1, q.pasteChars / q.answerLength), 2) : null }));
  if (!answers.length) return null;
  const chars = answers.reduce((n, a) => n + a.pasteChars, 0);
  const reach = (t: { chars: number; answers: number }) => chars >= t.chars || answers.length >= t.answers;
  if (!reach(c.low)) return null;
  const strength: FlagStrength = reach(c.high) ? 'high' : reach(c.medium) ? 'medium' : 'low';
  return {
    type: 'paste',
    strength,
    score: round(Math.min(1, Math.max(chars / (c.high.chars * 1.5), answers.length / (c.high.answers * 1.5))), 2),
    reason: {
      ar: `لصق نصًّا في ${answersAr(answers.length)} (عدد الأحرف الملصقة ${chars}).`,
      en: `Pasted text into ${plural(answers.length, 'written answer')} (${chars} characters pasted).`,
    },
    evidence: { pasteChars: chars, answers },
  };
}

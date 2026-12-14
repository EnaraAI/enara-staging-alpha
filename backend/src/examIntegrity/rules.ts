import type { FlagStrength } from './models';
import { RULES, type RouteKey, type RulesConfig } from './rules.config';
import type { AttemptSummary } from './summary';

// Exam integrity, step 2: the rule-based flags (docs/lms/ANTI_CHEAT.md). Pure functions: each takes the facts about one attempt
// and returns a flag (type, strength, score, reason in فصحى and English, evidence) or null. Loading the facts and raising the flags
// is runRules.ts. Every number comes from rules.config.ts. A rule with too little data to judge returns null.

/** format: the item format (knowledge tracing's evidenceInputs.ts formatOfQuestion), e.g. mcq, fill_blank, numeric, free_response. */
export interface RuleQuestion { id: string; type?: string; format?: string; objectiveIds?: string[]; difficulty?: number | null; cognitiveLevel?: number | null }
export interface RuleAnswer { questionId: string; correct: boolean }
/** The student's level on one objective BEFORE this test: P(mastery) from knowledge tracing (kt-v1), with forgetting up to the
 * start. source: the school's KT ledger, or a kt-v1 replay of the evidence where the ledger is off or too thin. */
export interface PriorLevel { objectiveId: string; source: 'kt_ledger' | 'kt_replay'; p: number; evidence: number }
/** Classmates' results on each question of the same test (this student left out). */
export interface PeerQuestion { answers: number; correct: number; times: number[] }
export type Peers = Record<string, PeerQuestion>;

export interface RuleFlag {
  type: 'unexpected_correct' | 'score_jump' | 'speed' | 'tab_leave' | 'paste';
  /** The key of its route in rules.config.ts `routes` (the type, or unexpected_correct_review for the review level). */
  routeKey: RouteKey;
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

// ---------- unexpected_correct

/** "9 من 10 أسئلةٍ مكتوبة" / "25 من 30 سؤالًا مكتوبًا" (the noun agrees with the second number). */
function ofWrittenAr(right: number, n: number): string {
  if (n === 1) return `${right} من سؤالٍ مكتوب واحد`;
  if (n === 2) return `${right} من سؤالين مكتوبين`;
  return n <= 10 ? `${right} من ${n} أسئلةٍ مكتوبة` : `${right} من ${n} سؤالًا مكتوبًا`;
}
const logit = (x: number) => Math.log(x / (1 - x));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const clip = (x: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, x));

/** The band of thresholds for this many questions (null below the first band). */
export function bandFor(n: number, cfg: RulesConfig['unexpectedCorrect'] = RULES.unexpectedCorrect) {
  let band: (typeof cfg.bands)[number] | null = null;
  for (const b of cfg.bands) if (n >= b.minItems) band = b;
  return band;
}

export function unexpectedCorrect(input: { questions: RuleQuestion[]; answers: RuleAnswer[]; levels: PriorLevel[]; peers?: Peers; objectiveTitles?: Record<string, string> }, cfg: RulesConfig = RULES): RuleFlag | null {
  const c = cfg.unexpectedCorrect;
  const items = input.questions.filter((q) => q.format && c.formats.includes(q.format));
  const band = bandFor(items.length, c);
  if (items.length < c.minItems || !band) return null;
  const levels = new Map(input.levels.filter((l) => l.evidence >= c.minEvidence).map((l) => [l.objectiveId, l]));
  const right = new Set(input.answers.filter((a) => a.correct).map((a) => a.questionId));
  const rows = items.map((q) => {
    // The weakest of the question's objectives with enough evidence; none: the default level.
    const level = (q.objectiveIds ?? []).map((o) => levels.get(o)).filter((l): l is PriorLevel => !!l).sort((a, b) => a.p - b.p)[0];
    const peer = input.peers?.[q.id];
    const peered = !!peer && peer.answers >= c.minPeers;
    const L = clip(level ? level.p : c.defaultLevel, c.clip);
    const d = clip(peered ? peer!.correct / peer!.answers : c.defaultPeerRate, c.clip);
    const p = clip(sigmoid(logit(L) + logit(d) - logit(c.pivot)), c.clip);
    return {
      questionId: q.id, right: right.has(q.id), p: round(p, 3),
      level: round(L, 3), levelSource: level ? level.source : 'default', levelEvidence: level?.evidence ?? 0,
      objectiveId: level?.objectiveId ?? q.objectiveIds?.[0] ?? null,
      classmatesRightRate: round(d, 3), classmates: peered ? peer!.answers : 0,
      pRaw: p,
    };
  });
  const expected = rows.reduce((n, r) => n + r.pRaw, 0);
  const variance = rows.reduce((n, r) => n + r.pRaw * (1 - r.pRaw), 0);
  const got = rows.filter((r) => r.right).length;
  const z = (got - expected) / Math.sqrt(variance);
  const level: 'flag' | 'review' | null = z >= band.flagZ ? 'flag' : items.length >= c.reviewMinItems && z >= band.reviewZ ? 'review' : null;
  if (!level) return null;
  // The confirmation questions ask about the skill of the right answer the model expected least.
  const least = rows.filter((r) => r.right).sort((a, b) => a.pRaw - b.pRaw)[0];
  const exp = Math.round(expected);
  const expAr = exp < 1 ? 'أقل من سؤالٍ واحد' : exp === 1 ? 'نحو سؤالٍ واحد' : exp === 2 ? 'نحو سؤالين' : `نحو ${exp}`;
  const expEn = exp < 1 ? 'fewer than 1' : `about ${exp}`;
  return {
    type: 'unexpected_correct',
    routeKey: level === 'flag' ? 'unexpected_correct' : 'unexpected_correct_review',
    strength: c.strength,
    score: round(Math.min(1, z / (band.flagZ * 1.5)), 2),
    reason: {
      ar: `أجاب إجابةً صحيحة عن ${ofWrittenAr(got, items.length)}، والمتوقع بحسب مستواه قبل الاختبار ${expAr}.`,
      en: `Answered ${got} of ${plural(items.length, 'written-answer question')} correctly; from their level before this test, ${expEn} ${exp <= 1 ? 'was' : 'were'} expected.`,
    },
    evidence: {
      level, z: round(z, 2), thresholds: { flag: band.flagZ, review: band.reviewZ, fromItems: band.minItems }, items: items.length, right: got,
      expected: round(expected, 1), model: 'unexpected-correct-v1',
      confirm: least ? { questions: c.confirmQuestions, questionId: least.questionId, objectiveId: least.objectiveId, objectiveTitle: least.objectiveId ? input.objectiveTitles?.[least.objectiveId] ?? null : null, p: least.p } : null,
      questions: rows.sort((a, b) => Number(b.right) - Number(a.right) || a.pRaw - b.pRaw).slice(0, c.evidenceItems).map(({ pRaw: _drop, ...r }) => r),
    },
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
    routeKey: 'score_jump',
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
    routeKey: 'speed',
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
    routeKey: 'tab_leave',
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
    routeKey: 'paste',
    strength,
    score: round(Math.min(1, Math.max(chars / (c.high.chars * 1.5), answers.length / (c.high.answers * 1.5))), 2),
    reason: {
      ar: `لصق نصًّا في ${answersAr(answers.length)} (عدد الأحرف الملصقة ${chars}).`,
      en: `Pasted text into ${plural(answers.length, 'written answer')} (${chars} characters pasted).`,
    },
    evidence: { pasteChars: chars, answers },
  };
}

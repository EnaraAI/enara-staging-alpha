import { askModel } from './nafsModel';
import { logger } from '../../utils/logging';
import { checkItem, type DraftItem } from './checks';
import { findOutcome, type NafsGrade } from './framework';
import { OFFICIAL_FORMS } from './officialForms2026';
import { rubricBrief, rubricFor, RUBRIC_LABEL, type Rubric } from './rubric2026';

// The exam generator's judge (Saudi pack PR 15). After the model drafts an item, the judge scores it against the rubric (derived from the
// official forms, «مستنتج من نماذج التهيئة — ليس معياراً رسمياً») and against the target outcome and its indicators, and checks that it has
// exactly one correct key: a second, metered model call that answers the item itself (without the key), plus the free rule checks.
// A failed item is regenerated once; if it fails again it still goes to the teacher, flagged, with the judge's reasons. The teacher sees
// the judge's score and reasons on every draft and approves or rejects it: the judge never approves anything.
export const JUDGE_FEATURE = 'sa_nafs_judge';
export const PASS_SCORE = 70;
const LETTERS = ['أ', 'ب', 'ج', 'د'];

export interface JudgeResult {
  score: number | null; pass: boolean; reasons: string[]; keyAgrees: boolean | null; correctCount: number | null; outcomeScore: number | null; rubricScore: number | null;
  rubricIssues: string[]; attempts: number; flagged: boolean; judged: boolean; label: string;
}

/** Free rubric checks: lengths and option balance against the forms' ranges (a little slack). */
export function rubricIssues(item: DraftItem, r: Rubric | null): string[] {
  if (!r) return [];
  const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
  const out: string[] = [];
  const sw = words(item.stem);
  if (sw < Math.floor(r.stemWords[0] * 0.5)) out.push(`جذع السؤال أقصر من المعتاد في النماذج (${sw} كلمة؛ المعتاد ${r.stemWords[0]}–${r.stemWords[1]})`);
  if (sw > Math.ceil(r.stemWords[1] * 1.3)) out.push(`جذع السؤال أطول من المعتاد في النماذج (${sw} كلمة؛ المعتاد ${r.stemWords[0]}–${r.stemWords[1]})`);
  const ol = item.options.map(words);
  if (Math.max(...ol) > r.optionWordsMax * 1.5 + 1) out.push(`أحد البدائل أطول من المعتاد (${Math.max(...ol)} كلمة؛ المعتاد حتى ${r.optionWordsMax})`);
  if (Math.min(...ol) > 0 && Math.max(...ol) / Math.min(...ol) > r.optionLengthRatioMax * 1.5 + 0.5) out.push('البدائل غير متقاربة الطول كما في النماذج');
  if (r.passageWords && item.passage) {
    const pw = words(item.passage);
    if (pw < r.passageWords[0] * 0.3 || pw > r.passageWords[1] * 1.3) out.push(`طول النص المقروء (${pw} كلمة) بعيد عن المعتاد (${r.passageWords[0]}–${r.passageWords[1]})`);
  }
  return out;
}

/** 2-3 official text items of the same subject and grade (Arabic forms, with a key), the same branch first: examples for the model. */
export function fewShot(subject: string, grade: number, branch: string, n = 3) {
  const pool = OFFICIAL_FORMS.filter((f) => f.lang === 'ar' && f.grade === grade).flatMap((f) => f.items.filter((i) => i.subject === subject && i.textStatus === 'clean' && i.key !== null).map((i) => ({ f, i })));
  const same = pool.filter((x) => x.i.branch === branch); const other = pool.filter((x) => x.i.branch !== branch);
  return [...same, ...other].slice(0, n).map(({ f, i }) => ({ id: i.id, form: f.title, stem: i.stem, options: i.options, key: i.key as number, branch: i.branch }));
}

export function fewShotBrief(ex: ReturnType<typeof fewShot>): string {
  if (!ex.length) return '';
  return ['أمثلة من نماذج التهيئة الرسمية للمادة والصف نفسيهما (للاستئناس بالأسلوب فقط؛ لا تنسخها ولا تعد صياغتها):',
    ...ex.map((e, k) => `مثال ${k + 1}: ${e.stem}\n${e.options.map((o, j) => `${LETTERS[j]}) ${o}`).join('  ')}\nالإجابة: ${LETTERS[e.key]}`)].join('\n');
}

const SYSTEM = [
  'أنت محكّم خبير في أسئلة الاختبارات الوطنية (نافس). تقوّم سؤال اختيار من متعدد كتبه نموذج لغوي لمعلم سيراجعه.',
  'أولاً: حُلّ السؤال بنفسك دون أن تُعطى الإجابة المقصودة: حدّد رقم البديل الصحيح (0 إلى 3)، وكم بديلاً صحيحاً فعلاً.',
  'ثانياً: قيّم من 0 إلى 5 مدى مطابقة السؤال لناتج التعلم ومؤشراته، ومن 0 إلى 5 مدى مطابقته لمعايير الكتابة.',
  'ثالثاً: اذكر الأسباب بإيجاز بالعربية الفصحى (عيوب محددة إن وجدت).',
  'أعد JSON فقط: {"answer":0,"correctCount":1,"outcome":4,"rubric":4,"reasons":["..."]}',
].join('\n');

function validateJudge(v: unknown) {
  const o = (v ?? {}) as Record<string, unknown>;
  const n = (x: unknown, lo: number, hi: number) => { const k = Number(x); if (!Number.isFinite(k) || k < lo || k > hi) throw new Error('out of range'); return k; };
  return { answer: o.answer === null ? null : n(o.answer, 0, 3), correctCount: n(o.correctCount, 0, 4), outcome: n(o.outcome, 0, 5), rubric: n(o.rubric, 0, 5),
    reasons: Array.isArray(o.reasons) ? o.reasons.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 300)).slice(0, 6) : [] };
}

/** Judges one drafted item: free checks + rubric checks + the model's own answer and scores. */
export async function judgeItem(item: DraftItem, target: { outcome: string; grade: NafsGrade; subject: string }, institutionId: string, bank: string[] = []): Promise<Omit<JudgeResult, 'attempts' | 'flagged'>> {
  const f = findOutcome(target.outcome)!;
  const r = rubricFor(target.subject, target.grade);
  const checks = checkItem(item, target.grade, bank);
  const rIssues = rubricIssues(item, r);
  const user = [
    `ناتج التعلم (${target.outcome}): ${f.outcome.text}`, `مؤشراته:\n${f.outcome.indicators.map((x, i) => `${i + 1}. ${x}`).join('\n')}`,
    r ? rubricBrief(r) : '',
    `السؤال:\n${item.passage ? `النص: ${item.passage}\n` : ''}${item.stem}\n${item.options.map((o, j) => `${j}) ${o}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
  let j: ReturnType<typeof validateJudge> | null = null;
  try {
    j = (await askModel({ feature: JUDGE_FEATURE, system: SYSTEM, user, maxTokens: 600, institutionId, validate: validateJudge, validationAttempts: 2, allowFallback: false })).value;
  } catch (error) {
    logger.info('sa_nafs_judge_unavailable', { institutionId, code: (error as { code?: string }).code ?? 'error' });
  }
  const reasons = [...checks.problems, ...rIssues];
  if (!j) {
    return { score: null, pass: false, reasons: [...reasons, 'تعذّر تقويم السؤال آلياً؛ يراجعه المعلم'], keyAgrees: null, correctCount: null, outcomeScore: null, rubricScore: null, rubricIssues: rIssues, judged: false, label: RUBRIC_LABEL };
  }
  const keyAgrees = j.answer === item.answerIndex;
  const singleKey = j.correctCount === 1 && keyAgrees;
  if (!keyAgrees) reasons.push(`حلّ المحكّم السؤال فاختار «${LETTERS[j.answer ?? 0] ?? '؟'}» لا «${LETTERS[item.answerIndex]}»`);
  if (j.correctCount !== 1) reasons.push(j.correctCount === 0 ? 'لا يوجد بديل صحيح في رأي المحكّم' : `في رأي المحكّم أكثر من بديل صحيح (${j.correctCount})`);
  reasons.push(...j.reasons);
  const score = Math.max(0, Math.round(100 * (0.4 * (j.outcome / 5) + 0.3 * (j.rubric / 5) + 0.3 * (singleKey ? 1 : 0))) - 10 * rIssues.length);
  const pass = singleKey && checks.ok && score >= PASS_SCORE;
  return { score, pass, reasons: [...new Set(reasons)], keyAgrees, correctCount: j.correctCount, outcomeScore: j.outcome, rubricScore: j.rubric, rubricIssues: rIssues, judged: true, label: RUBRIC_LABEL };
}

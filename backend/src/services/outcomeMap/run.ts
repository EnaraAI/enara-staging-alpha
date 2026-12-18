// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md, switch outcomeMap): the run and the report behind /api/maintenance/outcome-map/*.
// Embeddings first (our own multilingual-e5-small service, free): clear matches are applied at once; unclear ones may go to the
// tutor model under the hard USD cap (aiStep.ts); a dry run (the default) writes nothing and calls no AI, but reports how many
// objectives would go to AI and what that would cost. No human review queue; teachers and students see nothing new.
import { NAFS_CATALOGUE } from '../../saudi/nafs/outcomes2026';
import { LearningObjective } from '../../models/LearningObjective';
import { Curriculum } from '../../models/Curriculum';
import { Institution } from '../../models/Institution';
import { ItemSkillFlag, ObjectiveOutcomeLink, OUTCOME_FRAMEWORK, OutcomeMapDecision } from '../../models/OutcomeLink';
import { embedConfig, httpEmbedClient, type EmbedClient } from '../../examIntegrity/mishkat/embedClient';
import { engineV2 } from '../engineV2';
import { logger } from '../../utils/logging';
import { curriculumKeyOf, objectiveText, scopeOf, type CurriculumLike, type NafsSubject, type ObjectiveLike, type SkipReason } from './scope';
import { AI_CANDIDATES, decide, distribution, rank, thresholds, weights, type Scored, type Thresholds } from './match';
import { AI_MAX_TOKENS, BudgetGuard, SYSTEM_PROMPT, actualCallUsd, budgetCapUsd, buildUserPrompt, estimateCallUsd, tutorAiCaller, tutorPrices, validateAiReply, type AiCaller, type Prices } from './aiStep';

export const outcomeMapOn = (): boolean => engineV2('outcomeMap');

export interface NafsCandidate { code: string; text: string; passage: string; subject: NafsSubject; grade: number }

/** The NAFS outcomes of one subject and grade. passage (outcome text and its indicators) is what is embedded; text is shown to the AI. */
export function nafsCandidates(subject: NafsSubject, grade: number): NafsCandidate[] {
  const g = NAFS_CATALOGUE.find((s) => s.key === subject)?.grades.find((x) => x.grade === grade);
  return (g?.branches ?? []).flatMap((b) => b.subBranches.flatMap((sb) => sb.outcomes.map((o) => ({ code: o.code, text: o.text, passage: [o.text, ...o.indicators].join(' '), subject, grade }))));
}

export interface RunOptions {
  curriculumKey?: string; institutionId?: string; dryRun?: boolean; useAi?: boolean; limit?: number;
  /** Re-evaluate keys that already have a decision (links are replaced; AI cost adds to the total). */
  force?: boolean;
  /** Map grades 1-9 to the NAFS grade of their band (3, 6, 9). Off by default (only grades 3, 6 and 9). */
  gradeBands?: boolean;
  /** A lower cap for this run only; never above OUTCOME_MAP_AI_BUDGET_USD. */
  capUsd?: number;
}
export interface RunDeps { embed?: EmbedClient | null; ai?: AiCaller | null; prices?: Prices; thresholds?: Thresholds; env?: NodeJS.ProcessEnv }

type Unit = { key: string; objective: ObjectiveLike; text: string; grade: number; nafsGrade: number; subject: NafsSubject };

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export async function runOutcomeMap(opts: RunOptions = {}, deps: RunDeps = {}) {
  const dryRun = opts.dryRun !== false;
  const useAi = opts.useAi === true;
  const t = deps.thresholds ?? thresholds(deps.env);
  const limit = Math.max(1, Math.min(5000, Math.floor(opts.limit ?? 2000)));
  const skipped: Partial<Record<SkipReason | 'already_decided', number>> = {};
  const skip = (r: SkipReason | 'already_decided') => { skipped[r] = (skipped[r] ?? 0) + 1; };

  // 1. Objectives in scope (approved only: drafts are AI proposals still waiting for their teacher).
  const filter: Record<string, unknown> = { status: 'approved' };
  if (opts.institutionId) filter.institutionId = opts.institutionId;
  if (opts.curriculumKey) filter.curriculumKey = opts.curriculumKey;
  const objectives = (await LearningObjective.find(filter)
    .select('id institutionId curriculumId curriculumKey level subjectKey code title description language translations curriculumCodes')
    .sort({ id: 1 }).limit(limit).lean()) as unknown as ObjectiveLike[];
  const curIds = [...new Set(objectives.map((o) => o.curriculumId).filter(Boolean) as string[])];
  const instIds = [...new Set(objectives.map((o) => o.institutionId).filter(Boolean) as string[])];
  const [curricula, schools] = await Promise.all([
    curIds.length ? Curriculum.find({ id: { $in: curIds } }).select('id level courseName name').lean() : [],
    instIds.length ? Institution.find({ id: { $in: instIds } }).select('id country').lean() : [],
  ]);
  const curOf = new Map(curricula.map((c) => [c.id, c as CurriculumLike]));
  const saudi = new Set(schools.filter((s) => (s as { country?: string }).country === 'SA').map((s) => s.id));

  // 2. Scope and curriculum key; one unit per key (the first objective with that key represents it).
  const units = new Map<string, Unit>();
  for (const o of objectives) {
    const s = scopeOf(o, o.curriculumId ? curOf.get(o.curriculumId) ?? null : null, { saudiSchool: saudi.has(o.institutionId ?? ''), gradeBands: opts.gradeBands });
    if (!s.ok) { skip(s.reason); continue; }
    const text = objectiveText(o);
    if (!text) { skip('no_text'); continue; }
    const key = curriculumKeyOf(o, s);
    if (!units.has(key)) units.set(key, { key, objective: o, text, grade: s.grade, nafsGrade: s.nafsGrade, subject: s.subject });
  }
  const decided = opts.force ? new Set<string>() : new Set((await OutcomeMapDecision.find({ framework: OUTCOME_FRAMEWORK, key: { $in: [...units.keys()] } }).select('key').lean()).map((d) => d.key));
  const todo = [...units.values()].filter((u) => { if (decided.has(u.key)) { skip('already_decided'); return false; } return true; });

  const spentBefore = ((await OutcomeMapDecision.aggregate([{ $match: { framework: OUTCOME_FRAMEWORK } }, { $group: { _id: null, usd: { $sum: { $ifNull: ['$aiCostUsd', 0] } } } }]))[0]?.usd as number | undefined) ?? 0;
  const cap = Math.min(budgetCapUsd(deps.env), typeof opts.capUsd === 'number' && opts.capUsd >= 0 ? opts.capUsd : Infinity);
  const result = {
    enabled: true, dryRun, useAi, thresholds: t, gradeBands: opts.gradeBands === true,
    objectivesSeen: objectives.length, keys: units.size, evaluated: todo.length, skipped,
    appliedByEmbedding: 0, twoOutcomeLinks: 0, unclear: 0, noCloseOutcome: 0,
    sentToAi: 0, appliedByAi: 0, aiNoLink: {} as Record<string, number>, notSentBudget: 0,
    ai: { capUsd: cap, spentBeforeUsd: r6(spentBefore), wouldSend: 0, estimatedAllUsd: 0, estimatedWithinCapUsd: 0, actualUsd: 0, status: 'not_requested' as string },
    linksWritten: 0, distribution: distribution([]), error: undefined as string | undefined,
  };
  if (!todo.length) return result;

  // 3. Embeddings (our own service; texts are curriculum text, never learner text).
  const embed = deps.embed !== undefined ? deps.embed : (() => { const c = embedConfig(); return c ? httpEmbedClient(c) : null; })();
  if (!embed) { result.error = 'embed_not_configured'; return result; }
  const sets = new Map<string, NafsCandidate[]>();
  for (const u of todo) { const k = `${u.subject}:${u.nafsGrade}`; if (!sets.has(k)) sets.set(k, nafsCandidates(u.subject, u.nafsGrade)); }
  const allCands = [...sets.values()].flat();
  let vectors: Float32Array[];
  try {
    vectors = await embed.embed([...allCands.map((c) => c.passage), ...todo.map((u) => u.text)]);
  } catch (e) {
    logger.warn('outcome_map_embed_failed', { error: (e as Error).message.slice(0, 200) });
    result.error = 'embed_failed';
    return result;
  }
  const candVec = new Map(allCands.map((c, i) => [`${c.subject}:${c.grade}:${c.code}`, vectors[i]]));
  const now = new Date();
  const ranked: Scored[][] = [];
  const unclear: { u: Unit; top: Scored[]; cands: NafsCandidate[] }[] = [];

  const writeLinks = async (u: Unit, codes: string[], method: 'embedding' | 'ai', model: string, scores: (number | undefined)[], extra: { confidence?: number; aiCostUsd?: number; top: Scored[] }) => {
    if (dryRun) return;
    await ObjectiveOutcomeLink.deleteMany({ framework: OUTCOME_FRAMEWORK, key: u.key, outcomeCode: { $nin: codes } });
    for (let i = 0; i < codes.length; i++) {
      await ObjectiveOutcomeLink.updateOne(
        { framework: OUTCOME_FRAMEWORK, key: u.key, outcomeCode: codes[i] },
        { $set: { objectiveId: u.objective.id, institutionId: u.objective.institutionId, nafsGrade: u.nafsGrade, nafsSubject: u.subject, weight: weights(codes.length), method, ...(scores[i] !== undefined ? { score: scores[i] } : {}), ...(extra.confidence !== undefined ? { confidence: extra.confidence } : {}), model, status: 'active' } },
        { upsert: true },
      );
      result.linksWritten++;
    }
    await OutcomeMapDecision.updateOne(
      { framework: OUTCOME_FRAMEWORK, key: u.key },
      { $set: { objectiveId: u.objective.id, nafsGrade: u.nafsGrade, nafsSubject: u.subject, result: 'linked', method, top: extra.top.slice(0, 3).map((s) => ({ code: s.code, score: r6(s.score) })), decidedAt: now }, $unset: { reason: 1 }, ...(extra.aiCostUsd ? { $inc: { aiCostUsd: r6(extra.aiCostUsd) } } : {}) },
      { upsert: true },
    );
  };

  todo.forEach((u, i) => {
    const cands = sets.get(`${u.subject}:${u.nafsGrade}`)!;
    const top = rank(vectors[allCands.length + i], cands.map((c) => ({ code: c.code, vector: candVec.get(`${c.subject}:${c.grade}:${c.code}`)! })));
    ranked.push(top);
    const d = decide(top, t);
    if (d.kind === 'none') result.noCloseOutcome++;
    else if (d.kind === 'unclear') { result.unclear++; unclear.push({ u, top, cands }); }
    else { result.appliedByEmbedding++; if (d.codes.length > 1) result.twoOutcomeLinks++; }
  });
  result.distribution = distribution(ranked);
  for (let i = 0; i < todo.length; i++) {
    const d = decide(ranked[i], t);
    if (d.kind === 'clear') await writeLinks(todo[i], d.codes, 'embedding', embed.model, d.scores, { top: ranked[i] });
  }

  // 4. Unclear objectives: an estimate always; AI calls only when asked, not a dry run, and within the cap.
  const prices = deps.prices ?? tutorPrices();
  const prompts = unclear.map((x) => {
    const shown = x.top.slice(0, AI_CANDIDATES).map((s) => x.cands.find((c) => c.code === s.code)!);
    const user = buildUserPrompt(x.u.text, shown);
    return { ...x, shown, user, estimate: estimateCallUsd(SYSTEM_PROMPT, user, AI_MAX_TOKENS, prices) };
  });
  const plan = new BudgetGuard(cap, spentBefore);
  for (const p of prompts) {
    result.ai.estimatedAllUsd += p.estimate;
    if (plan.allows(p.estimate)) { plan.record(p.estimate); result.ai.wouldSend++; result.ai.estimatedWithinCapUsd += p.estimate; }
  }
  result.ai.estimatedAllUsd = r6(result.ai.estimatedAllUsd);
  result.ai.estimatedWithinCapUsd = r6(result.ai.estimatedWithinCapUsd);
  if (!useAi || !prompts.length) { result.ai.status = useAi ? 'nothing_to_send' : 'not_requested'; return result; }
  if (dryRun) { result.ai.status = 'dry_run_not_called'; return result; }
  const call = deps.ai !== undefined ? deps.ai : tutorAiCaller();
  if (!call) { result.ai.status = 'ai_not_configured'; return result; }
  result.ai.status = 'ran';
  const guard = new BudgetGuard(cap, spentBefore);
  let errorsInRow = 0;
  for (let i = 0; i < prompts.length; i++) {
    const p = prompts[i];
    if (!guard.allows(p.estimate)) { result.notSentBudget = prompts.length - i; result.ai.status = 'stopped_at_cap'; break; }
    result.sentToAi++;
    let cost = p.estimate;
    let verdict: ReturnType<typeof validateAiReply> | { ok: false; reason: 'ai_error' };
    let model = 'unknown';
    try {
      const reply = await call(SYSTEM_PROMPT, p.user, AI_MAX_TOKENS, p.u.objective.institutionId);
      model = reply.model;
      if (reply.inputTokens > 0 || reply.outputTokens > 0) cost = actualCallUsd(reply.inputTokens, reply.outputTokens, prices);
      verdict = validateAiReply(reply.text, p.shown.map((c) => c.code));
      errorsInRow = 0;
    } catch (e) {
      logger.warn('outcome_map_ai_failed', { error: (e as Error).message.slice(0, 200) });
      verdict = { ok: false, reason: 'ai_error' };
      errorsInRow++;
    }
    guard.record(cost);
    result.ai.actualUsd += cost;
    if (verdict.ok) {
      result.appliedByAi++;
      await writeLinks(p.u, verdict.codes, 'ai', model, verdict.codes.map((c) => p.top.find((s) => s.code === c)?.score), { confidence: verdict.confidence, aiCostUsd: cost, top: p.top });
    } else {
      result.aiNoLink[verdict.reason] = (result.aiNoLink[verdict.reason] ?? 0) + 1;
      await OutcomeMapDecision.updateOne(
        { framework: OUTCOME_FRAMEWORK, key: p.u.key },
        { $set: { objectiveId: p.u.objective.id, nafsGrade: p.u.nafsGrade, nafsSubject: p.u.subject, result: 'no_link', method: 'ai', reason: verdict.reason, top: p.top.slice(0, 3).map((s) => ({ code: s.code, score: r6(s.score) })), decidedAt: now }, $inc: { aiCostUsd: r6(cost) } },
        { upsert: true },
      );
      if (opts.force) await ObjectiveOutcomeLink.deleteMany({ framework: OUTCOME_FRAMEWORK, key: p.u.key });
    }
    if (errorsInRow >= 3) { result.ai.status = 'stopped_after_errors'; break; }
  }
  result.ai.actualUsd = r6(result.ai.actualUsd);
  return result;
}

/** Link counts by method, status, subject and grade; coverage per NAFS outcome; flagged items. Counts only (no learner ids). */
export async function outcomeMapReport() {
  const [links, decisions, flags] = await Promise.all([
    ObjectiveOutcomeLink.find({ framework: OUTCOME_FRAMEWORK }).select('key outcomeCode method status nafsSubject nafsGrade').lean(),
    OutcomeMapDecision.find({ framework: OUTCOME_FRAMEWORK }).select('result method reason aiCostUsd').lean(),
    ItemSkillFlag.aggregate([{ $group: { _id: { status: '$status', reason: '$reason' }, n: { $sum: 1 } } }]),
  ]);
  const count = <T>(xs: T[], f: (x: T) => string) => xs.reduce<Record<string, number>>((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const perOutcome = count(links.filter((l) => l.status === 'active'), (l) => l.outcomeCode);
  const coverage = NAFS_CATALOGUE.flatMap((s) => s.grades.flatMap((g) => g.branches.flatMap((b) => b.subBranches.flatMap((sb) => sb.outcomes.map((o) => ({ code: o.code, subject: s.key, grade: g.grade, links: perOutcome[o.code] ?? 0 }))))));
  return {
    framework: OUTCOME_FRAMEWORK,
    links: { total: links.length, keys: new Set(links.map((l) => l.key)).size, byMethod: count(links, (l) => l.method), byStatus: count(links, (l) => l.status), bySubject: count(links, (l) => l.nafsSubject), byGrade: count(links, (l) => String(l.nafsGrade)) },
    decisions: { total: decisions.length, byResult: count(decisions, (d) => `${d.result}:${d.method ?? 'none'}`), noLinkReasons: count(decisions.filter((d) => d.result === 'no_link'), (d) => d.reason ?? 'unknown') },
    aiSpentUsd: r6(decisions.reduce((s, d) => s + (d.aiCostUsd ?? 0), 0)),
    aiCapUsd: budgetCapUsd(),
    coverage: { outcomes: coverage.length, covered: coverage.filter((c) => c.links > 0).length, perOutcome: coverage },
    itemFlags: flags.map((f) => ({ status: f._id.status, reason: f._id.reason, n: f.n })),
  };
}

/** Where the objectives come from (owner question, 18 Dec 2026): approved and draft objectives grouped by school, curriculum, subject,
 * origin (seed, teacher, AI extraction), language and status, with the NAFS scope verdict per group (grade bands on). Counts and
 * curriculum/school names only; no learner data. */
export async function objectiveBreakdown() {
  const objectives = (await LearningObjective.find({})
    .select('id institutionId curriculumId curriculumKey level subjectKey code status origin language curriculumCodes')
    .limit(5000).lean()) as unknown as (ObjectiveLike & { status?: string; origin?: string; language?: string })[];
  const curIds = [...new Set(objectives.map((o) => o.curriculumId).filter(Boolean) as string[])];
  const instIds = [...new Set(objectives.map((o) => o.institutionId).filter(Boolean) as string[])];
  const [curricula, schools] = await Promise.all([
    curIds.length ? Curriculum.find({ id: { $in: curIds } }).select('id level courseName name').lean() : [],
    instIds.length ? Institution.find({ id: { $in: instIds } }).select('id name country').lean() : [],
  ]);
  const curOf = new Map(curricula.map((c) => [c.id, c as CurriculumLike & { name?: string; courseName?: string; level?: string }]));
  const schoolOf = new Map(schools.map((s) => [s.id, s as { id: string; name?: string; country?: string }]));
  const groups = new Map<string, Record<string, unknown> & { n: number; scope: Record<string, number> }>();
  for (const o of objectives) {
    const cur = o.curriculumId ? curOf.get(o.curriculumId) ?? null : null;
    const school = schoolOf.get(o.institutionId ?? '');
    const s = scopeOf(o, cur, { saudiSchool: school?.country === 'SA', gradeBands: true });
    const row = {
      institutionId: o.institutionId ?? null, school: school?.name ?? null, country: school?.country ?? null,
      curriculumId: o.curriculumId ?? null, curriculum: cur?.name ?? null, course: cur?.courseName ?? null, level: o.level ?? cur?.level ?? null,
      curriculumKey: o.curriculumKey ?? null, subjectKey: o.subjectKey ?? null, origin: o.origin ?? null, language: o.language ?? null, status: o.status ?? null,
    };
    const k = JSON.stringify(row);
    const g = groups.get(k) ?? { ...row, n: 0, scope: {} };
    g.n += 1;
    const verdict = s.ok ? `nafs:${s.subject}:g${s.nafsGrade}` : s.reason;
    g.scope[verdict] = (g.scope[verdict] ?? 0) + 1;
    groups.set(k, g);
  }
  const rows = [...groups.values()].sort((a, b) => b.n - a.n);
  const count = (f: (o: (typeof objectives)[number]) => string) => objectives.reduce<Record<string, number>>((m, o) => { const k = f(o); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  return { total: objectives.length, byStatus: count((o) => o.status ?? 'none'), byOrigin: count((o) => o.origin ?? 'none'), groups: rows };
}

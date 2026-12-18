// Outcome map (docs/tutor/OUTCOME_MAP_PLAN.md, switch outcomeMap): the run and the report behind /api/maintenance/outcome-map/*.
// Each objective is linked to the outcome list of its own curriculum (pick.ts picks it; frameworks.ts holds the lists); objectives
// whose list does not exist yet are counted as waiting, with the reason, never as "outside".
// Embeddings first (our own multilingual-e5-small service, free): clear matches are applied at once; unclear ones may go to the
// tutor model under the hard USD cap (aiStep.ts); a dry run (the default) writes nothing and calls no AI, but reports how many
// objectives would go to AI and what that would cost. No human review queue; teachers and students see nothing new.
import { LearningObjective } from '../../models/LearningObjective';
import { Curriculum } from '../../models/Curriculum';
import { Institution } from '../../models/Institution';
import { ItemSkillFlag, ObjectiveOutcomeLink, OUTCOME_FRAMEWORK, OutcomeMapDecision } from '../../models/OutcomeLink';
import { embedConfig, httpEmbedClient, type EmbedClient } from '../../examIntegrity/mishkat/embedClient';
import { engineV2 } from '../engineV2';
import { logger } from '../../utils/logging';
import { objectiveText, type CurriculumLike, type NafsSubject, type ObjectiveLike } from './scope';
import { pickFramework, unitKeyOf, type Picked } from './pick';
import { NAFS_KEY, frameworkOutcomes, frameworkSummary, getFramework, listFrameworks, outcomesOf } from './frameworks';
import { AI_CANDIDATES, decide, distribution, rank, thresholds, weights, type Scored, type Thresholds } from './match';
import { AI_MAX_TOKENS, BudgetGuard, SYSTEM_PROMPT, systemPromptFor, actualCallUsd, budgetCapUsd, buildUserPrompt, estimateCallUsd, tutorAiCaller, tutorPrices, validateAiReply, type AiCaller, type Prices } from './aiStep';

export const outcomeMapOn = (): boolean => engineV2('outcomeMap');

export interface NafsCandidate { code: string; text: string; passage: string; subject: NafsSubject; grade: number }

/** The NAFS outcomes of one subject and grade. passage (outcome text and its indicators) is what is embedded; text is shown to the AI. */
export function nafsCandidates(subject: NafsSubject, grade: number): NafsCandidate[] {
  return outcomesOf(NAFS_KEY, subject, String(grade)).map((o) => ({ code: o.code, text: o.text, passage: o.passage, subject, grade }));
}

/** A candidate outcome of any list (its framework key, subject and level travel with it). */
export interface Candidate { framework: string; code: string; text: string; passage: string; subject: string; level: string }
export function candidatesOf(framework: string, subject: string, level: string): Candidate[] {
  return outcomesOf(framework, subject, level || null).map((o) => ({ framework, code: o.code, text: o.text, passage: o.passage, subject: o.subject, level: o.level }));
}

/** The AI system prompt for a list: the NAFS prompt word for word as before; other lists name themselves. */
export function promptFor(framework: string): string {
  if (framework === NAFS_KEY) return SYSTEM_PROMPT;
  const f = getFramework(framework);
  return f ? systemPromptFor(f) : SYSTEM_PROMPT;
}

export interface RunOptions {
  curriculumKey?: string; institutionId?: string; dryRun?: boolean; useAi?: boolean; limit?: number;
  /** Re-evaluate keys that already have a decision (links are replaced; AI cost adds to the total). */
  force?: boolean;
  /** Map grades 1-9 to the NAFS grade of their band (3, 6, 9). Off by default (only grades 3, 6 and 9). */
  gradeBands?: boolean;
  /** A lower cap for this run only; never above OUTCOME_MAP_AI_BUDGET_USD. */
  capUsd?: number;
  /** Only objectives whose picked list is this one (nafs2026, cefr, ...). */
  framework?: string;
}
export interface RunDeps { embed?: EmbedClient | null; ai?: AiCaller | null; prices?: Prices; thresholds?: Thresholds; env?: NodeJS.ProcessEnv }

type Unit = { id: string; key: string; objective: ObjectiveLike; text: string; pick: Picked };
/** The per-list fields stored on links and decisions: subject and level always; NAFS rows also keep nafsGrade and nafsSubject. */
const rowFields = (p: Picked) => ({ subject: p.subject, level: p.level, ...(p.framework === NAFS_KEY ? { nafsGrade: p.nafsGrade, nafsSubject: p.nafsSubject } : {}) });
type FwCounts = { keys: number; evaluated: number; appliedByEmbedding: number; unclear: number; noCloseOutcome: number; sentToAi: number; appliedByAi: number };
const fwCounts = (): FwCounts => ({ keys: 0, evaluated: 0, appliedByEmbedding: 0, unclear: 0, noCloseOutcome: 0, sentToAi: 0, appliedByAi: 0 });

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export async function runOutcomeMap(opts: RunOptions = {}, deps: RunDeps = {}) {
  const dryRun = opts.dryRun !== false;
  // Embeddings only unless the caller asks for AI (and it is not a dry run).
  const useAi = opts.useAi === true;
  const t = deps.thresholds ?? thresholds(deps.env);
  const limit = Math.max(1, Math.min(5000, Math.floor(opts.limit ?? 2000)));
  const skipped: Record<string, number> = {};
  const skip = (r: string) => { skipped[r] = (skipped[r] ?? 0) + 1; };
  const waiting: Record<string, number> = {};

  // 1. Approved objectives (drafts are AI proposals still waiting for their teacher).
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
  const countryOf = new Map(schools.map((s) => [s.id, (s as { country?: string }).country ?? null]));

  // 2. The list per objective, then the curriculum key; one unit per (list, key): the first objective with that key represents it.
  const units = new Map<string, Unit>();
  for (const o of objectives) {
    const p = pickFramework(o, o.curriculumId ? curOf.get(o.curriculumId) ?? null : null, { country: countryOf.get(o.institutionId ?? '') ?? null, gradeBands: opts.gradeBands });
    if (!p.ok) { waiting[p.waiting] = (waiting[p.waiting] ?? 0) + 1; continue; }
    if (opts.framework && p.framework !== opts.framework) { skip('other_framework'); continue; }
    const text = objectiveText(o, getFramework(p.framework)?.language ?? 'ar');
    if (!text) { skip('no_text'); continue; }
    const key = unitKeyOf(o, p);
    const id = `${p.framework}|${key}`;
    if (!units.has(id)) units.set(id, { id, key, objective: o, text, pick: p });
  }
  const byFramework: Record<string, FwCounts> = {};
  const fc = (fw: string) => (byFramework[fw] ??= fwCounts());
  for (const u of units.values()) fc(u.pick.framework).keys++;
  const prior = opts.force || !units.size ? [] : await OutcomeMapDecision.find({ key: { $in: [...new Set([...units.values()].map((u) => u.key))] } }).select('framework key').lean();
  const decided = new Set(prior.map((d) => `${(d as { framework?: string }).framework ?? OUTCOME_FRAMEWORK}|${d.key}`));
  const todo = [...units.values()].filter((u) => { if (decided.has(u.id)) { skip('already_decided'); return false; } fc(u.pick.framework).evaluated++; return true; });

  // The $1 cap is one total over every list.
  const spentBefore = ((await OutcomeMapDecision.aggregate([{ $group: { _id: null, usd: { $sum: { $ifNull: ['$aiCostUsd', 0] } } } }]))[0]?.usd as number | undefined) ?? 0;
  const cap = Math.min(budgetCapUsd(deps.env), typeof opts.capUsd === 'number' && opts.capUsd >= 0 ? opts.capUsd : Infinity);
  const result = {
    enabled: true, dryRun, useAi, thresholds: t, gradeBands: opts.gradeBands === true, framework: opts.framework ?? null,
    objectivesSeen: objectives.length, keys: units.size, evaluated: todo.length, skipped, waiting,
    waitingTotal: Object.values(waiting).reduce((a, b) => a + b, 0),
    byFramework,
    appliedByEmbedding: 0, twoOutcomeLinks: 0, unclear: 0, noCloseOutcome: 0,
    sentToAi: 0, appliedByAi: 0, aiNoLink: {} as Record<string, number>, notSentBudget: 0,
    ai: { capUsd: cap, spentBeforeUsd: r6(spentBefore), wouldSend: 0, estimatedAllUsd: 0, estimatedWithinCapUsd: 0, actualUsd: 0, status: 'not_requested' as string },
    linksWritten: 0, distribution: distribution([]), distributionByFramework: {} as Record<string, ReturnType<typeof distribution>>, error: undefined as string | undefined,
  };
  if (!todo.length) return result;

  // 3. Embeddings (our own service; texts are curriculum text, never learner text). Each unit is compared with its own list's
  //    outcomes for its subject and level.
  const embed = deps.embed !== undefined ? deps.embed : (() => { const c = embedConfig(); return c ? httpEmbedClient(c) : null; })();
  if (!embed) { result.error = 'embed_not_configured'; return result; }
  const setKey = (p: Picked) => `${p.framework}:${p.subject}:${p.level}`;
  const sets = new Map<string, Candidate[]>();
  for (const u of todo) { const k = setKey(u.pick); if (!sets.has(k)) sets.set(k, candidatesOf(u.pick.framework, u.pick.subject, u.pick.level)); }
  const allCands = [...sets.values()].flat();
  let vectors: Float32Array[];
  try {
    vectors = await embed.embed([...allCands.map((c) => c.passage), ...todo.map((u) => u.text)]);
  } catch (e) {
    logger.warn('outcome_map_embed_failed', { error: (e as Error).message.slice(0, 200) });
    result.error = 'embed_failed';
    return result;
  }
  const cid = (c: { framework: string; subject: string; level: string; code: string }) => `${c.framework}:${c.subject}:${c.level}:${c.code}`;
  const candVec = new Map(allCands.map((c, i) => [cid(c), vectors[i]]));
  const now = new Date();
  const ranked: Scored[][] = [];
  const rankedBy: Record<string, Scored[][]> = {};
  const unclear: { u: Unit; top: Scored[]; cands: Candidate[] }[] = [];

  const writeLinks = async (u: Unit, codes: string[], method: 'embedding' | 'ai', model: string, scores: (number | undefined)[], extra: { confidence?: number; aiCostUsd?: number; top: Scored[] }) => {
    if (dryRun) return;
    const framework = u.pick.framework;
    await ObjectiveOutcomeLink.deleteMany({ framework, key: u.key, outcomeCode: { $nin: codes } });
    for (let i = 0; i < codes.length; i++) {
      await ObjectiveOutcomeLink.updateOne(
        { framework, key: u.key, outcomeCode: codes[i] },
        { $set: { objectiveId: u.objective.id, institutionId: u.objective.institutionId, ...rowFields(u.pick), weight: weights(codes.length), method, ...(scores[i] !== undefined ? { score: scores[i] } : {}), ...(extra.confidence !== undefined ? { confidence: extra.confidence } : {}), model, status: 'active' } },
        { upsert: true },
      );
      result.linksWritten++;
    }
    await OutcomeMapDecision.updateOne(
      { framework, key: u.key },
      { $set: { objectiveId: u.objective.id, ...rowFields(u.pick), result: 'linked', method, top: extra.top.slice(0, 3).map((s) => ({ code: s.code, score: r6(s.score) })), decidedAt: now }, $unset: { reason: 1 }, ...(extra.aiCostUsd ? { $inc: { aiCostUsd: r6(extra.aiCostUsd) } } : {}) },
      { upsert: true },
    );
  };

  todo.forEach((u, i) => {
    const cands = sets.get(setKey(u.pick))!;
    const top = rank(vectors[allCands.length + i], cands.map((c) => ({ code: c.code, vector: candVec.get(cid(c))! })));
    ranked.push(top);
    (rankedBy[u.pick.framework] ??= []).push(top);
    const d = decide(top, t);
    const f = fc(u.pick.framework);
    if (d.kind === 'none') { result.noCloseOutcome++; f.noCloseOutcome++; }
    else if (d.kind === 'unclear') { result.unclear++; f.unclear++; unclear.push({ u, top, cands }); }
    else { result.appliedByEmbedding++; f.appliedByEmbedding++; if (d.codes.length > 1) result.twoOutcomeLinks++; }
  });
  result.distribution = distribution(ranked);
  for (const [fw, rows] of Object.entries(rankedBy)) result.distributionByFramework[fw] = distribution(rows);
  for (let i = 0; i < todo.length; i++) {
    const d = decide(ranked[i], t);
    if (d.kind === 'clear') await writeLinks(todo[i], d.codes, 'embedding', embed.model, d.scores, { top: ranked[i] });
  }

  // 4. Unclear objectives: an estimate always; AI calls only when asked, not a dry run, and within the cap. The prompt names the list.
  const prices = deps.prices ?? tutorPrices();
  const prompts = unclear.map((x) => {
    const shown = x.top.slice(0, AI_CANDIDATES).map((s) => x.cands.find((c) => c.code === s.code)!);
    const system = promptFor(x.u.pick.framework);
    const user = buildUserPrompt(x.u.text, shown);
    return { ...x, shown, system, user, estimate: estimateCallUsd(system, user, AI_MAX_TOKENS, prices) };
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
    fc(p.u.pick.framework).sentToAi++;
    let cost = p.estimate;
    let verdict: ReturnType<typeof validateAiReply> | { ok: false; reason: 'ai_error' };
    let model = 'unknown';
    try {
      const reply = await call(p.system, p.user, AI_MAX_TOKENS, p.u.objective.institutionId);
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
    const framework = p.u.pick.framework;
    if (verdict.ok) {
      result.appliedByAi++;
      fc(framework).appliedByAi++;
      await writeLinks(p.u, verdict.codes, 'ai', model, verdict.codes.map((c) => p.top.find((s) => s.code === c)?.score), { confidence: verdict.confidence, aiCostUsd: cost, top: p.top });
    } else {
      result.aiNoLink[verdict.reason] = (result.aiNoLink[verdict.reason] ?? 0) + 1;
      await OutcomeMapDecision.updateOne(
        { framework, key: p.u.key },
        { $set: { objectiveId: p.u.objective.id, ...rowFields(p.u.pick), result: 'no_link', method: 'ai', reason: verdict.reason, top: p.top.slice(0, 3).map((s) => ({ code: s.code, score: r6(s.score) })), decidedAt: now }, $inc: { aiCostUsd: r6(cost) } },
        { upsert: true },
      );
      if (opts.force) await ObjectiveOutcomeLink.deleteMany({ framework, key: p.u.key });
    }
    if (errorsInRow >= 3) { result.ai.status = 'stopped_after_errors'; break; }
  }
  result.ai.actualUsd = r6(result.ai.actualUsd);
  return result;
}

/** Per outcome list: link counts by method, status, subject and level; decisions; coverage per outcome. AI spend in total (one cap).
 *  Counts only (no learner ids). With framework, only that list. */
export async function outcomeMapReport(opts: { framework?: string } = {}) {
  const fwFilter = (key: string) => (key === OUTCOME_FRAMEWORK ? { $in: [OUTCOME_FRAMEWORK, null] } : key);
  const lists = listFrameworks().filter((f) => !opts.framework || f.key === opts.framework);
  const [allDecisions, flags] = await Promise.all([
    OutcomeMapDecision.find({}).select('framework aiCostUsd').lean(),
    ItemSkillFlag.aggregate([{ $group: { _id: { status: '$status', reason: '$reason' }, n: { $sum: 1 } } }]),
  ]);
  const count = <T>(xs: T[], f: (x: T) => string) => xs.reduce<Record<string, number>>((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const frameworks = [];
  for (const def of lists) {
    const [links, decisions] = await Promise.all([
      ObjectiveOutcomeLink.find({ framework: fwFilter(def.key) }).select('key outcomeCode method status subject level nafsSubject nafsGrade').lean(),
      OutcomeMapDecision.find({ framework: fwFilter(def.key) }).select('result method reason aiCostUsd').lean(),
    ]);
    const subj = (l: { subject?: string; nafsSubject?: string }) => l.subject ?? l.nafsSubject ?? 'unknown';
    const lvl = (l: { level?: string; nafsGrade?: number }) => l.level ?? (l.nafsGrade !== undefined ? String(l.nafsGrade) : 'unknown');
    const perOutcome = count(links.filter((l) => l.status === 'active'), (l) => l.outcomeCode);
    const coverage = frameworkOutcomes(def.key).map((o) => ({ code: o.code, subject: o.subject, level: o.level, links: perOutcome[o.code] ?? 0 }));
    frameworks.push({
      ...frameworkSummary(def),
      links: { total: links.length, keys: new Set(links.map((l) => l.key)).size, byMethod: count(links, (l) => l.method), byStatus: count(links, (l) => l.status), bySubject: count(links, subj), byLevel: count(links, lvl) },
      decisions: { total: decisions.length, byResult: count(decisions, (d) => `${d.result}:${d.method ?? 'none'}`), noLinkReasons: count(decisions.filter((d) => d.result === 'no_link'), (d) => d.reason ?? 'unknown') },
      aiSpentUsd: r6(decisions.reduce((s, d) => s + (d.aiCostUsd ?? 0), 0)),
      coverage: { outcomes: coverage.length, covered: coverage.filter((c) => c.links > 0).length, perOutcome: coverage },
    });
  }
  return {
    frameworks,
    aiSpentUsd: r6(allDecisions.reduce((s, d) => s + (d.aiCostUsd ?? 0), 0)),
    aiCapUsd: budgetCapUsd(),
    itemFlags: flags.map((f) => ({ status: f._id.status, reason: f._id.reason, n: f.n })),
  };
}

/** Where the objectives come from (owner question, 18 Dec 2026): approved and draft objectives grouped by school, curriculum, subject,
 * origin (seed, teacher, AI extraction), language and status, with the picked outcome list per group (grade bands on) as
 * <list>:<subject>:<level>, or waiting:<reason> when its list does not exist yet. Counts and curriculum/school names only; no learner
 * data. */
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
  const approved: Record<string, number> = {};
  const groups = new Map<string, Record<string, unknown> & { n: number; list: Record<string, number> }>();
  for (const o of objectives) {
    const cur = o.curriculumId ? curOf.get(o.curriculumId) ?? null : null;
    const school = schoolOf.get(o.institutionId ?? '');
    const s = pickFramework(o, cur, { country: school?.country ?? null, gradeBands: true });
    const row = {
      institutionId: o.institutionId ?? null, school: school?.name ?? null, country: school?.country ?? null,
      curriculumId: o.curriculumId ?? null, curriculum: cur?.name ?? null, course: cur?.courseName ?? null, level: o.level ?? cur?.level ?? null,
      curriculumKey: o.curriculumKey ?? null, subjectKey: o.subjectKey ?? null, origin: o.origin ?? null, language: o.language ?? null, status: o.status ?? null,
    };
    const k = JSON.stringify(row);
    const g = groups.get(k) ?? { ...row, n: 0, list: {} };
    g.n += 1;
    const verdict = s.ok ? `${s.framework}:${s.subject}:${s.level}` : `waiting:${s.waiting}`;
    if (o.status === 'approved') { const k2 = s.ok ? s.framework : `waiting:${s.waiting}`; approved[k2] = (approved[k2] ?? 0) + 1; }
    g.list[verdict] = (g.list[verdict] ?? 0) + 1;
    groups.set(k, g);
  }
  const rows = [...groups.values()].sort((a, b) => b.n - a.n);
  const count = (f: (o: (typeof objectives)[number]) => string) => objectives.reduce<Record<string, number>>((m, o) => { const k = f(o); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  return { total: objectives.length, byStatus: count((o) => o.status ?? 'none'), byOrigin: count((o) => o.origin ?? 'none'), approvedByList: approved, groups: rows };
}

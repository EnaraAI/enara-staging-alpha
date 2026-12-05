// Knowledge tracing Phase 1 simulation harness: the Phase 1 gate (docs/specs/knowledge-tracing-phase1-plan.md §5). SIMULATION ONLY:
// fake learners, a fake school, a throwaway database.
//
// Three conditions, the same learners, items and seeds:
//   A0  a plain AI tutor: the live tutor model with only the course materials (skills and items); it chooses what to practise next.
//   A1  today's ENARA tutor: the real tutor route (createApp, POST /api/me/tutor/sessions/:id/messages), KT_ENGINE off for its
//       school (shadow: nothing reads it) and adaptive mastery context off; the next skill is today's rule (resolveTeachingObjective:
//       the weakest mastery-v1 objective of the lesson).
//   B   ENARA with knowledge tracing: the real tutor route with KT_ENGINE on for its school; review first, next skill and move on come
//       from ktService.sessionPlan (plan §3), and the tutor's context carries the plan's lines.
// Every condition uses the live tutor model (DeepSeek V4.1 Flash) through lms-test's maintenance route (the key stays on the server),
// as rolePlaySim.ts does. Closed items are graded by the key; free-response items by the live short-answer grader (evaluateShort,
// on the same model). Every answer becomes a real LearningEvent -> evidence -> mastery-v1 and the kt ledger (evidenceProcessor).
// Whether an answer is right comes from the hidden learner (ktSim/hidden.ts), never from a model. The learner's words are voiced by the
// Anthropic API (KT_SIM_VOICE_MODEL, default claude-opus-5-5 at low effort) when a valid key is given, else by fixed templates (the
// report says which). Hidden learning is the same in every condition: practice at T, tutor explanations at T_explain = 0.3 T.
//
// Needs: MONGODB_URI (throwaway; else in-memory), LMSTEST_MAINTENANCE_TOKEN (real runs), KT_SIM_ANTHROPIC_KEY* (optional, never printed).
// Usage: npx tsx src/scripts/ktSim.ts [--fake] [--learners 40] [--continuous 10] [--sessions 5] [--turns 6] [--subjects a,b]
//        [--concurrency 6] [--seed 1] [--estimate-only]       Output: KT_SIM_OUT (default ./kt-sim): report.md, results.json.
// Gate 2 options: [--days 30 --per-week 3] (a schedule: sessions every 7/per-week days over `days`, instead of --sessions)
//        [--variant v4-twoday] (the session-plan rules, see VARIANTS) [--h 7|14|30] (default half-life) [--spacing on|off].
// The seed keys the learners: a new seed is new learners (tune on seeds 1-2, gate on a fresh seed 3).
// Learning-science options (docs/specs/tutor-learning-science-plan.md): [--effects none|half|research] (teaching-move effects in the
//        hidden learner, ktSim/hidden.ts; default none) [--conditions B] (run only some conditions; compare runs with ktSimCompare.ts).
import http from 'http';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { HiddenLearner, Oracle, T_EXPLAIN_SHARE, makeLearner, rng, seedOf, type EffectMode, type LearnerProfile, type Move, type SimSkill } from './ktSim/hidden';
import { CONDITIONS, METRICS, TARGETS, gate, table, type AnswerPoint, type Condition, type LearnerRun, type Table } from './ktSim/metrics';

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const FAKE = process.argv.includes('--fake');
const ESTIMATE_ONLY = process.argv.includes('--estimate-only');
const N_BKT = Number(arg('learners', '40'));
const N_CONT = Number(arg('continuous', '10'));
const SESSIONS = Number(arg('sessions', '5'));
const TURNS = Number(arg('turns', '6'));
const CONCURRENCY = Number(arg('concurrency', '6'));
const SEED = Number(arg('seed', '1'));
const DAYS = Number(arg('days', '0'));
const PER_WEEK = Number(arg('per-week', '0'));
/** Session days: a schedule over DAYS at PER_WEEK sessions a week when given (gate 2 item 5), else gate 1's fixed days. */
export function sessionDays(days: number, perWeek: number, sessions: number): number[] {
  if (days > 0 && perWeek > 0) { const out: number[] = []; for (let i = 0; ; i += 1) { const d = Math.round((i * 7) / perWeek); if (d >= days) break; out.push(d); } return out; }
  return [0, 1, 3, 6, 10, 15, 21, 28].slice(0, sessions);
}
const SESSION_DAYS = sessionDays(DAYS, PER_WEEK, SESSIONS);
const SPACING = arg('spacing', 'off') === 'on';
/** Hidden forgetting model: 'sudden' (a skill is lost all at once) or 'gradual' (smooth decay of memory strength). */
const FORGETTING = (arg('forgetting', 'sudden') === 'gradual' ? 'gradual' : 'sudden') as 'sudden' | 'gradual';
/**
 * Session-plan variants (gate 2 tuning), cumulative. Every variant passes the real session length to the plan (change 3).
 *   v0-old     gate 1's rules: P >= 0.95 now, no T_eff, review takes recent errors too, one day is enough
 *   v1-sticky  + the lasting mastered status and T_eff (changes 1-2)
 *   v2-due     + review only due skills
 *   v3-lines   + recognition moves on at 0.90
 *   v4-twoday  + unaided right answers on two different days (the live defaults)
 */
export const VARIANTS: Record<string, Record<string, unknown>> = {
  'v0-old': { sticky: false, tScaling: false, dueOnlyReview: false, rules: { recognition: { line: 0.95, needFreeResponse: false, needDays: 0 }, production: { line: 0.95, needFreeResponse: true, needDays: 0 } } },
  'v1-sticky': { sticky: true, tScaling: true, dueOnlyReview: false, rules: { recognition: { line: 0.95, needFreeResponse: false, needDays: 0 }, production: { line: 0.95, needFreeResponse: true, needDays: 0 } } },
  'v2-due': { sticky: true, tScaling: true, dueOnlyReview: true, rules: { recognition: { line: 0.95, needFreeResponse: false, needDays: 0 }, production: { line: 0.95, needFreeResponse: true, needDays: 0 } } },
  'v3-lines': { sticky: true, tScaling: true, dueOnlyReview: true, rules: { recognition: { line: 0.9, needFreeResponse: false, needDays: 0 }, production: { line: 0.95, needFreeResponse: true, needDays: 0 } } },
  'v4-twoday': { sticky: true, tScaling: true, dueOnlyReview: true, rules: { recognition: { line: 0.9, needFreeResponse: false, needDays: 2 }, production: { line: 0.95, needFreeResponse: true, needDays: 2 } } },
};
const EFFECTS = (['none', 'half', 'research'].includes(arg('effects', 'none')!) ? arg('effects', 'none') : (() => { throw new Error('--effects must be none, half or research'); })()) as EffectMode;
const RUN_CONDITIONS = (arg('conditions')?.split(',').map((x) => x.trim()).filter(Boolean) ?? [...CONDITIONS]) as Condition[];
if (!RUN_CONDITIONS.length || RUN_CONDITIONS.some((c) => !CONDITIONS.includes(c))) throw new Error(`--conditions must list some of ${CONDITIONS.join(', ')}`);
/**
 * Today's tutor turn for a child or an EAL learner goes over the load caps (more than one new term, more than two example steps or
 * more than one instruction) with this chance. A SIMULATION ASSUMPTION; it matters only with --effects half or research.
 */
export const BASE_OVERLOAD = 0.5;
/** EAL in the simulation: a learner in a bilingual subject whose weaker-language gap is at least this. */
export const EAL_GAP = 0.1;
/** The tutor's move on the target, decided by code (today: an explanation; later PRs add the methods' moves behind their switches). */
const STAGE_MOVE = { full: 'example_full', late: 'example_late', early: 'example_early', independent: 'independent' } as const;
export function moveFor(input: { loadSensitive: boolean; draw: number; recall?: boolean; stage?: keyof typeof STAGE_MOVE; capped?: boolean }): Move {
  // Method 1 (retrievalFirst): the plan says recall and this is the session's first turn on the skill.
  // Method 3 (fadeByMastery): otherwise the plan's worked-example stage for a procedural skill.
  const kind = input.recall ? 'recall' : input.stage ? STAGE_MOVE[input.stage] : 'explain';
  // Method 5 (loadCaps): a capped reply is never over the caps. The draw is taken either way, so the random stream does not shift.
  return { kind, overload: !input.capped && input.loadSensitive && input.draw < BASE_OVERLOAD };
}
/** A recall question is graded by code (never the canned grader, which marks every open answer right): the next closed item. */
export function itemIndexFor<T extends { format: string }>(items: T[], cursor: number, closedOnly: boolean): number {
  if (!closedOnly) return cursor % items.length;
  for (let i = 0; i < items.length; i += 1) { const j = (cursor + i) % items.length; if (items[j].format !== 'free_response') return j; }
  return cursor % items.length;
}
const VARIANT = arg('variant', 'v4-twoday')!;
if (!VARIANTS[VARIANT]) throw new Error(`unknown --variant ${VARIANT} (one of ${Object.keys(VARIANTS).join(', ')})`);
const DEFAULT_H = Number(arg('h', '7'));
/** --params file.json: fitted per-skill parameters { "<subject skill id>": { L0, T, S, H } } (from ktSimFit.ts), set on every
 * condition's objectives (the engine is the same in every condition). Omitted: defaults. */
const PARAMS_FILE = arg('params');
const FITTED: Record<string, { L0?: number; T?: number; S?: number; H?: number }> = PARAMS_FILE ? JSON.parse(readFileSync(PARAMS_FILE, 'utf8')).params ?? {} : {};
/** --dump-ledger: write every live evidence row of the run (all conditions) to ledger.json, for fitting. */
const DUMP_LEDGER = process.argv.includes('--dump-ledger');
/** --tuning '{"tScaling":false}': fields on top of the variant (for single-rule checks); recorded in the report. */
const TUNING_EXTRA = (() => { try { return JSON.parse(arg('tuning', '{}')!) as Record<string, unknown>; } catch { throw new Error('--tuning must be JSON'); } })();
const TUNING = { ...VARIANTS[VARIANT], ...TUNING_EXTRA };
const OUT = process.env.KT_SIM_OUT || path.resolve('kt-sim');
const SITE = 'https://lms-test.enara.app';
const ROOT = path.resolve(__dirname, '../../');
const FLAGS = JSON.parse(readFileSync(path.resolve(ROOT, '../deploy/lms-test.flags.json'), 'utf8')) as { features: { flags: Record<string, string> }[] };
const flag = (k: string) => FLAGS.features.find((f) => f.flags[k])?.flags[k] ?? '';
/** --v2 loadCaps: engine switches added on top of lms-test's (learning method 5). */
const EXTRA_V2 = (arg('v2') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const BASE_V2 = [...flag('ENARA_ENGINE_V2').split(',').map((x) => x.trim()).filter((x) => x && !/^ds[A-Z]/.test(x)), ...EXTRA_V2];
/** Learning method 5 in the simulation: with loadCaps on, no tutor turn goes over the load caps. */
const LOAD_CAPS_ON = EXTRA_V2.includes('loadCaps');
const VOICE_MODEL = process.env.KT_SIM_VOICE_MODEL || 'claude-opus-5-5';
// Opus 5.5 list prices per million tokens (input, output), for the cost line only.
const VOICE_PRICE = { in: 4, out: 20 };

// ------------------------------------------------------------------------------------------------ fixtures (data only)
interface Item { id: string; format: string; language: 'en' | 'ar'; prompt: string; options?: string[]; answer: string; wrongAnswer: string; explainer: string }
interface Skill { id: string; code: string; title: { en: string; ar: string }; skillType: 'recognition' | 'production'; prerequisites: string[]; curriculumCodes: { framework: string; code: string }[]; items: Item[] }
interface Subject { subjectId: string; name: { en: string; ar: string }; languageOfInstruction: 'en' | 'ar' | 'bilingual'; skills: Skill[] }
const FIXTURES = process.env.KT_SIM_FIXTURES || path.resolve(ROOT, 'sim/kt/subjects');
export function loadSubjects(only?: string[]): Subject[] {
  const all = ['en-efl', 'ar-l1', 'math', 'sci-physics'].filter((s) => !only?.length || only.includes(s));
  return all.filter((s) => existsSync(path.join(FIXTURES, `${s}.json`))).map((s) => JSON.parse(readFileSync(path.join(FIXTURES, `${s}.json`), 'utf8')) as Subject);
}

// ------------------------------------------------------------------------------------------------ the tutor model (through lms-test)
const usage = { ktContextTurns: 0, tutorCalls: 0, tutorIn: 0, tutorOut: 0, voiceCalls: 0, voiceIn: 0, voiceOut: 0, graderCalls: 0, failures: 0 };
async function llm(system: string, messages: { role: 'user' | 'assistant'; content: string }[], maxTokens = 800): Promise<string> {
  usage.tutorCalls += 1;
  if (system.includes('- Knowledge tracing (from quiz and assessment answers)')) usage.ktContextTurns += 1; // B's tutor turns that carry the plan
  if (FAKE) return fakeReply(system, messages);
  const token = process.env.LMSTEST_MAINTENANCE_TOKEN;
  if (!token) throw new Error('LMSTEST_MAINTENANCE_TOKEN is not set');
  const body = JSON.stringify({ system: system.slice(0, 60_000), messages: messages.slice(-40).map((m) => ({ role: m.role, content: m.content.slice(0, 8000) })), max_tokens: maxTokens });
  for (let attempt = 1; ; attempt += 1) {
    const r = await fetch(`${SITE}/api/maintenance/llm-compare`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(65_000) }).catch(() => null);
    const j = r?.ok ? (await r.json().catch(() => null)) as { ok?: boolean; text?: string; usage?: { input_tokens?: number; output_tokens?: number } } | null : null;
    if (j?.ok && typeof j.text === 'string') { usage.tutorIn += j.usage?.input_tokens ?? 0; usage.tutorOut += j.usage?.output_tokens ?? 0; return j.text; }
    if (attempt >= 6) { usage.failures += 1; throw new Error(`llm-compare failed (HTTP ${r?.status ?? 0})`); }
    await new Promise((res) => setTimeout(res, (r?.status === 429 ? 15_000 : 3000) * attempt));
  }
}
function fakeReply(system: string, messages: { role: string; content: string }[]): string {
  if (/short answer means the same/.test(system)) return '{"correct": true, "scoreExplanation": "fake", "feedback": "fake", "flags": []}';
  if (/PLAIN_TUTOR/.test(system)) { const ids = [...system.matchAll(/\[skill ([^\]]+)\]/g)].map((m) => m[1]); return `Let's practise. [[next: ${ids[messages.length % Math.max(1, ids.length)] ?? ''}]]`; }
  return `[[assess verdict=NOT_EVALUATED relevance=NO_ACTIVE_ITEM next=NEW_ITEM]]\nGood. Here is the idea again in one line. (${(messages.at(-1)?.content ?? '').length})`;
}
async function startShim(): Promise<string> {
  const { DEEPSEEK_REMINDER } = await import('../services/llmProvider');
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      try {
        const b = JSON.parse(raw) as { messages: { role: string; content: string }[]; max_tokens?: number; stream?: boolean };
        const system = b.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n').replace(`\n\n${DEEPSEEK_REMINDER}`, '');
        const msgs = b.messages.filter((m) => m.role !== 'system').map((m) => ({ role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant', content: m.content }));
        const text = await llm(system, msgs, b.max_tokens ?? 800);
        if (b.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0 } })}\n\ndata: [DONE]\n\n`);
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'sim', model: flag('TUTOR_LLM_MODEL'), choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0 } }));
        }
      } catch (e) {
        res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: String(e).slice(0, 200) }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
}

// ------------------------------------------------------------------------------------------------ the learner's voice (Anthropic)
type VoiceClient = { messages: { create: (p: Record<string, unknown>) => Promise<{ content: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number }; stop_reason?: string }> } };
let voice: VoiceClient | null = null;
let voiceStatus = 'templates (no Anthropic key was given)';
async function setupVoice() {
  if (FAKE) { voiceStatus = 'templates (fake run)'; return; }
  const keys = Object.entries(process.env).filter(([k, v]) => /^KT_SIM_ANTHROPIC_KEY/.test(k) && v && v.trim().length > 20).map(([, v]) => v!.trim());
  if (!keys.length) return;
  const Anthropic = (await import('@anthropic-ai/sdk')).default;
  for (const key of keys) {
    const c = new Anthropic({ apiKey: key, timeout: 60_000, maxRetries: 3 });
    try {
      await c.models.list({ limit: 1 });
      voice = c as unknown as VoiceClient;
      voiceStatus = `Anthropic API, ${VOICE_MODEL} (low effort)`;
      return;
    } catch (e) {
      const status = (e as { status?: number }).status;
      voiceStatus = `templates (an Anthropic key was given but the API refused it: HTTP ${status ?? 'error'})`;
    }
  }
}
const VOICE_SYSTEM = 'You voice a simulated school learner in a test of a tutoring system (SIMULATION ONLY). Write ONLY the learner\'s short message: the answer to the question, as this learner would type it. You are told whether the answer must be right or wrong and what to say; keep exactly that meaning (do not fix a wrong answer, do not spoil a right one). 1-2 short sentences, no explanations of what you are doing.';
function templateVoice(item: Item, correct: boolean, mixed: boolean, r: () => number): string {
  const a = correct ? item.answer : item.wrongAnswer;
  if (item.language === 'ar') return mixed ? `I think ${a}` : [`أظن أن الإجابة ${a}`, `${a}`, `الإجابة: ${a}`][Math.floor(r() * 3)];
  return mixed ? `أظن ${a}` : [`I think it's ${a}.`, `${a}`, `My answer is ${a}.`][Math.floor(r() * 3)];
}
async function voiceAnswer(p: LearnerProfile, item: Item, correct: boolean, mixed: boolean, r: () => number): Promise<string> {
  if (!voice) return templateVoice(item, correct, mixed, r);
  const lang = mixed ? (item.language === 'ar' ? 'Arabic with a few English words' : 'English with a few Arabic words') : item.language === 'ar' ? 'Arabic (Egyptian learner; mostly formal)' : 'simple English (Egyptian learner)';
  const user = `Learner: ${p.ageBand === 'child' ? 'a child aged 11' : 'a teenager aged 14'} from Egypt.\nQuestion: ${item.prompt}${item.options?.length ? `\nOptions: ${item.options.join(' | ')}` : ''}\nThe answer must be ${correct ? 'RIGHT' : 'WRONG'}: say "${correct ? item.answer : item.wrongAnswer}" (same meaning).\nWrite it in ${lang}.`;
  usage.voiceCalls += 1;
  try {
    const res = await voice.messages.create({ model: VOICE_MODEL, max_tokens: 1024, output_config: { effort: 'low' }, system: VOICE_SYSTEM, messages: [{ role: 'user', content: user }] });
    usage.voiceIn += res.usage?.input_tokens ?? 0; usage.voiceOut += res.usage?.output_tokens ?? 0;
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join(' ').trim();
    return text.slice(0, 400) || templateVoice(item, correct, mixed, r);
  } catch {
    usage.failures += 1;
    return templateVoice(item, correct, mixed, r);
  }
}

// ------------------------------------------------------------------------------------------------ the fake school
const SCHOOL: Record<Condition, string> = { A0: 'sim-kt-a0', A1: 'sim-kt-a1', B: 'sim-kt-b' };
const oid = (c: Condition, skillId: string) => `${c}.${skillId}`;
const skillOf = (objectiveId: string) => objectiveId.replace(/^(A0|A1|B)\./, '');
const QTYPE: Record<string, string> = { mcq: 'multiple-choice', true_false: 'true-false', fill_blank: 'short-answer', numeric: 'short-answer', free_response: 'open-response' };

async function seedSchool(M: Record<string, any>, subjects: Subject[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const learning = { learning_intelligence_enabled: true, mastery_tracking_enabled: true };
  await M.Institution.create({ id: SCHOOL.A0, name: 'Simulation A0', features: learning, learningSettings: { adultLearners: false } });
  await M.Institution.create({ id: SCHOOL.A1, name: 'Simulation A1', features: learning, learningSettings: { adultLearners: false } });
  await M.Institution.create({ id: SCHOOL.B, name: 'Simulation B', features: { ...learning, adaptive_pedagogy_enabled: true }, learningSettings: { adultLearners: false } });
  for (const c of CONDITIONS) {
    for (const s of subjects) {
      const cur = `cur-${c}-${s.subjectId}`;
      const languages = s.languageOfInstruction === 'en' ? ['English'] : s.languageOfInstruction === 'ar' ? ['Arabic'] : ['English', 'Arabic'];
      await M.Curriculum.create({ id: cur, name: s.name.en, institutionId: SCHOOL[c], courseName: s.name.en, type: s.subjectId === 'en-efl' ? 'Language' : 'National', level: s.subjectId === 'en-efl' ? 'A2' : 'Grade 8', languages, summary: 'Simulation course', lastUpdated: '2026-11-29', status: 'deployed', chapters: [{ id: `lsn-${c}-${s.subjectId}`, title: s.name.en, description: s.skills.map((k) => k.title.en).join('; ') }] });
      for (const k of s.skills) {
        await M.LearningObjective.create({ id: oid(c, k.id), institutionId: SCHOOL[c], curriculumId: cur, courseId: `crs-${c}-${s.subjectId}`, subjectId: s.subjectId, lessonIds: [`lsn-${c}-${s.subjectId}`], code: k.code, title: k.title.en, translations: { ar: { title: k.title.ar } }, status: 'approved', origin: 'seed', skillType: k.skillType, curriculumCodes: k.curriculumCodes, prerequisiteObjectiveIds: k.prerequisites.map((p) => oid(c, p)), ...(FITTED[k.id] ? { kt: FITTED[k.id] } : {}) });
      }
      await M.Assessment.collection.insertOne({ id: `asm-${c}-${s.subjectId}`, institutionId: SCHOOL[c], subject: s.name.en, title: `${s.name.en} practice`, origin: 'live', questions: s.skills.flatMap((k) => k.items.map((it) => ({
        id: it.id, type: QTYPE[it.format] ?? 'engine', text: it.prompt, options: it.options, correctAnswer: it.answer, objectiveIds: [oid(c, k.id)], points: 1,
        ...(QTYPE[it.format] ? {} : { engine: { type: it.format, options: it.options ?? [], answer_key: it.answer, language: it.language } }),
      }))) });
    }
  }
}

async function seedLearner(M: Record<string, any>, c: Condition, s: Subject, key: string) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const id = `${key}-${c}`;
  const school = SCHOOL[c];
  await M.Batch.create({ id: `b-${id}`, name: 'B', institutionId: school, academicYear: '2026', studentCount: 1 });
  await M.Student.create({ id: `s-${id}`, name: `Sim ${id}`, email: `${id}@sim.test`, grade: 'Grade 8', institutionId: school, batchId: `b-${id}`, learnerAgeBand: 'teen' });
  await M.StudentCredit.create({ studentId: `s-${id}`, institutionId: school, limit: 1_000_000, usage: 0, period: 'monthly', status: 'active', restrictedFeatures: [] });
  await M.User.create({ email: `${id}@sim.test`, password: PW_HASH, role: 'student', name: `Sim ${id}`, status: 'active', institutionId: school, studentId: `s-${id}` });
  await M.CourseInstance.create({ id: `cls-${id}`, courseId: `crs-${c}-${s.subjectId}`, courseName: s.name.en, institutionId: school, academicYear: '2026', batchId: `b-${id}`, curriculumId: `cur-${c}-${s.subjectId}`, studentIds: [`s-${id}`], instructorIds: [], visibility: 'student' });
  return { email: `${id}@sim.test`, student: `s-${id}`, course: `crs-${c}-${s.subjectId}`, lesson: `lsn-${c}-${s.subjectId}` };
}
let PW_HASH = '';

// ------------------------------------------------------------------------------------------------ one learner in one condition
const A0_SYSTEM = (s: Subject) => `PLAIN_TUTOR. You are an AI tutor for a ${s.name.en} course for Egyptian Grade 8 learners. Course materials (the skills in teaching order, with one teaching note each):\n${s.skills.map((k) => `[skill ${k.id}] ${k.code} ${k.title.en}: ${k.items[0]?.explainer ?? ''}`).join('\n')}\n\nEach turn: give short feedback on the learner's last answer if there is one, teach the next point briefly (2-4 sentences), in the learner's language. You choose what the learner should practise next. End every reply with one line exactly like [[next: <skill id>]] naming the skill to practise next (the system then gives the learner a practice question on it).`;

interface Ctx { M: Record<string, any>; api: (p: string, token: string | null, body?: unknown) => Promise<any> } // eslint-disable-line @typescript-eslint/no-explicit-any

async function runLearner(ctx: Ctx, s: Subject, profile: LearnerProfile, c: Condition): Promise<LearnerRun> {
  const { M, api } = ctx;
  const skills: SimSkill[] = s.skills.map((k) => ({ id: k.id, prerequisites: k.prerequisites }));
  const start = new Date('2026-12-01T08:00:00Z');
  // Same seeds in every condition: the hidden learner and the voice start from the same point.
  const hidden = new HiddenLearner(profile, skills, seedOf(SEED, profile.key, 'hidden'), start, SPACING, FORGETTING, EFFECTS);
  // Teaching moves draw from their own stream, so with --effects none every learner's sequence is exactly as before.
  const rMove = rng(seedOf(SEED, profile.key, 'moves'));
  const loadSensitive = profile.ageBand === 'child' || (s.languageOfInstruction === 'bilingual' && profile.gap >= EAL_GAP);
  const moveCounts: Record<string, number> = {};
  const oracle = profile.kind === 'bkt' ? new Oracle(profile, skills, (id) => hidden.H(id)) : null;
  const r = rng(seedOf(SEED, profile.key, 'voice'));
  const startMastered = new Set(s.skills.filter((k) => hidden.mastered(k.id)).map((k) => k.id));
  const ids = await seedLearner(M, c, s, profile.key);
  const token = (await api('/api/auth/login', null, { email: ids.email, password: 'sim-password-not-secret' })).token as string;
  const { recordLearningEvents } = await import('../services/learningEvents');
  const { processPendingEvidence } = await import('../services/evidenceProcessor');
  const { KtLedgerRow, KtMasteryState } = await import('../models/KtLedger');
  const { sessionPlan } = await import('../services/kt/session');
  const { resolveTeachingObjective } = await import('../services/learningContext');
  const { evaluateShort } = await import('../services/autoGrading');
  const { guessFor } = await import('../services/kt/params');
  const { ITEM_FORMAT_SEED } = await import('../data/kt/itemFormats');
  const { masteryNow } = await import('../services/kt/engine');
  const { StudentObjectiveMastery } = await import('../models/StudentObjectiveMastery');
  const v1Of = async (objectiveId: string) => { const m = await StudentObjectiveMastery.findOne({ studentId: ids.student, objectiveId }).select('masteryEstimate').lean(); return typeof m?.masteryEstimate === 'number' ? m.masteryEstimate : null; };
  const itemCursor = new Map<string, number>();
  const answers: AnswerPoint[] = [];
  let a0Next: string | null = null;
  let turnsDone = 0;
  let n = 0;
  let at = start;
  for (let si = 0; si < SESSION_DAYS.length; si += 1) {
    at = new Date(start.getTime() + SESSION_DAYS[si] * 86_400_000);
    let sessId: string | null = null;
    if (c !== 'A0') { const sess = await api('/api/me/tutor/sessions', token, { courseId: ids.course, lessonId: ids.lesson }); sessId = sess.id ?? sess.session?.id; }
    const convo: { role: 'user' | 'assistant'; content: string }[] = [];
    hidden.newSession();
    const seenThisSession = new Set<string>();
    let learnerMsg = s.languageOfInstruction === 'ar' ? 'مرحبًا، أنا مستعد للتدريب.' : 'Hello, I am ready to practise.';
    for (let t = 0; t < TURNS; t += 1) {
      at = new Date(at.getTime() + 3 * 60_000);
      // 1. What to practise (the condition's rule).
      let target: string;
      let isReview = false;
      let recallFirst = false;
      let stage: 'full' | 'late' | 'early' | 'independent' | undefined;
      if (c === 'B') {
        // The real session length (gate 2 change 3): review takes floor(20%) of these turns.
        const plan = await sessionPlan({ learnerId: ids.student, institutionId: SCHOOL.B, subjectId: s.subjectId, now: at, turnBudget: TURNS });
        const rev = t < plan.reviewTurns && plan.review.length ? plan.review[t % plan.review.length].skillId : null;
        isReview = Boolean(rev);
        target = skillOf(rev ?? plan.current ?? plan.next[0]?.skillId ?? oid('B', s.skills[s.skills.length - 1].id));
        // Method 4 (interleaveReview): every other practice turn on a learned target goes to its similar learned skill.
        const mixWith = !rev ? plan.mixWith?.[oid('B', target)] : undefined;
        if (mixWith && (t - plan.reviewTurns) % 2 === 1) target = skillOf(mixWith);
        recallFirst = plan.firstMove?.[oid('B', target)] === 'recall' && !seenThisSession.has(target);
        stage = plan.fadeStage?.[oid('B', target)];
      } else if (c === 'A1') {
        const res = await resolveTeachingObjective({ institutionId: SCHOOL.A1, studentId: ids.student, lessonId: ids.lesson });
        target = skillOf(res.objectiveId ?? oid('A1', s.skills[0].id));
      } else {
        target = a0Next && s.skills.some((k) => k.id === a0Next) ? a0Next : s.skills[0].id;
      }
      const skill = s.skills.find((k) => k.id === target)!;
      const onKnown = hidden.mastered(target); // before the turn: was this skill already known?
      // 2. The tutor's turn (the live model): feedback on the last answer and teaching on the target.
      let reply = '';
      try {
        if (c === 'A0') {
          convo.push({ role: 'user', content: learnerMsg });
          reply = await llm(A0_SYSTEM(s), convo, 600);
          convo.push({ role: 'assistant', content: reply });
          a0Next = /\[\[next:\s*([^\]\s]+)\s*\]\]/.exec(reply)?.[1] ?? null;
        } else {
          await M.TutorSession.updateOne({ id: sessId }, { $set: { objectiveId: oid(c, target) } });
          const res = await api(`/api/me/tutor/sessions/${sessId}/messages`, token, { text: `${learnerMsg}\n(Next practice topic: ${skill.title.en})` });
          reply = String(res.assistantMessage?.text ?? '');
        }
      } catch (e) {
        usage.failures += 1;
        reply = '';
        if (t === 0 && si === 0) throw e;
      }
      // The explanation teaches the target (tagged by code, never judged by the tutor): T_explain for the hidden learner and the oracle.
      // Teaching moves (ls-1): the move is decided by code from the plan; with no method switch on it is today's explanation.
      const move = moveFor({ loadSensitive, draw: rMove(), recall: recallFirst, stage, capped: LOAD_CAPS_ON && c === 'B' });
      seenThisSession.add(target);
      if (reply) {
        const key = `${move.kind}${move.overload ? '+overload' : ''}`; moveCounts[key] = (moveCounts[key] ?? 0) + 1;
        const share = hidden.tutorTurn(target, at, move); oracle?.explanation(target, at, share);
      }
      // 3. A practice item on the target: correctness from the hidden learner, words from the voice, grade as live.
      const k = itemCursor.get(target) ?? 0;
      itemCursor.set(target, k + 1);
      const item = skill.items[itemIndexFor(skill.items, k, move.kind === 'recall')];
      at = new Date(at.getTime() + 60_000);
      const guess = guessFor(ITEM_FORMAT_SEED.find((f) => f.id === item.format), item.options?.length);
      const v1Before = await v1Of(oid(c, target));
      const weaker = s.languageOfInstruction === 'bilingual' && item.language === 'en';
      const mixed = hidden.isMixed(target);
      const right = hidden.answer(target, at, guess, weaker);
      const mixedLanguage = s.languageOfInstruction === 'bilingual' && r() < 0.2;
      const said = await voiceAnswer(profile, item, right, mixedLanguage, r);
      let score = right ? 1 : 0;
      let gradedBy: 'rule' | 'ai' = 'rule';
      if (item.format === 'free_response') {
        gradedBy = 'ai';
        usage.graderCalls += 1;
        try {
          const e = await evaluateShort({ id: `att-${ids.student}-${n}`, institutionId: SCHOOL[c] } as never, { id: item.id, type: 'short-answer', text: item.prompt, correctAnswer: item.answer, points: 1 } as never, said);
          score = Math.max(0, Math.min(1, Number((e as { points?: number }).points ?? 0)));
        } catch { gradedBy = 'rule'; }
      }
      n += 1;
      await recordLearningEvents([{ studentId: ids.student, institutionId: SCHOOL[c], type: 'question_answered', source: 'assessment', verified: true, gradedBy, subject: s.name.en,
        refs: { assessmentId: `asm-${c}-${s.subjectId}`, questionId: item.id, attemptId: `att-${ids.student}-${n}` }, objectiveIds: [oid(c, target)],
        outcome: gradedBy === 'rule' ? { correct: score >= 1, answer: said.slice(0, 200) } : { correct: score >= 1, score }, idempotencyKey: `sim:${ids.student}:${n}`, at } as never]);
      await processPendingEvidence({ studentId: ids.student, limit: 50 });
      const row = await KtLedgerRow.findOne({ learner_id: ids.student, skill_id: oid(c, target), kind: 'evidence' }).sort({ occurred_at: -1, recorded_at: -1 }).lean();
      const graded = score >= 0.5;
      const oracleP = oracle ? oracle.evidence(target, at, graded, guess, weaker) : null;
      hidden.opportunity(target, at, 1);
      const v1After = await v1Of(oid(c, target));
      if (row) answers.push({ pBefore: row.p_before, pAfter: row.p_after, predicted: row.p_before * (1 - row.params.S) + (1 - row.p_before) * row.params.G, correct: graded, oracle: oracleP, hidden: hidden.state(target), skill: target, review: isReview, onKnown, v1Before, v1After, move: move.kind, mixed });
      learnerMsg = `${item.prompt}\n${said}`;
      turnsDone += 1;
    }
  }
  const end = at;
  const states = await KtMasteryState.find({ learner_id: ids.student }).lean();
  const { learnerForgetFactor } = await import('../services/kt/session');
  const hFactor = await learnerForgetFactor(ids.student);
  const pEnd = (st: (typeof states)[number]) => masteryNow({ p: st.p_mastery, l0: st.l0, halfLife: st.half_life, lastAt: new Date(st.last_evidence_at), hFactor }, end);
  const enara = states.filter((st) => pEnd(st) >= 0.95);
  // The lasting status as parents and the tutor see it: mastered and not due (a mastered skill decayed below 0.8 shows as due for
  // review, so it is not a claim that the learner knows it now).
  const { ktTuning } = await import('../services/kt/config');
  const { skillStatus } = await import('../services/kt/engine');
  const tu = ktTuning();
  // "Shown as mastered": the status parents and teachers would see at the end (review line, display line, check-up all applied).
  const status = states.filter((st) => skillStatus({ p: st.p_mastery, l0: st.l0, halfLife: st.half_life, lastAt: new Date(st.last_evidence_at), evidenceCount: st.evidence_count, mastered: st.mastered, hFactor }, end, { sticky: tu.sticky, reviewLine: tu.reviewLine, displayLine: tu.displayLine, checkupDays: tu.checkupDays }) === 'mastered');
  const statusAll = states.filter((st) => st.mastered === true);
  const v1 = await StudentObjectiveMastery.find({ studentId: ids.student, masteryStatus: 'mastered' }).select('objectiveId').lean();
  const isFalse = (skillId: string) => !hidden.mastered(skillOf(skillId));
  const ret = (d: number) => s.skills.reduce((a, k) => a + hidden.retention(k.id, end, d), 0) / s.skills.length;
  return {
    learner: profile.key, subject: s.subjectId, kind: profile.kind, condition: c, turns: turnsDone, answers,
    newlyMastered: s.skills.filter((k) => !startMastered.has(k.id) && hidden.mastered(k.id)).length,
    retention7: ret(7), retention30: ret(30),
    enaraMastered: enara.length, falseMastered: enara.filter((st) => isFalse(st.skill_id)).length,
    falseSkills: enara.filter((st) => isFalse(st.skill_id)).map((st) => skillOf(st.skill_id)),
    statusMastered: status.length, statusFalse: status.filter((st) => isFalse(st.skill_id)).length,
    statusFalseSkills: status.filter((st) => isFalse(st.skill_id)).map((st) => skillOf(st.skill_id)),
    statusAllMastered: statusAll.length, statusAllFalse: statusAll.filter((st) => isFalse(st.skill_id)).length, forgetFactor: hFactor, trueH: profile.H,
    v1Mastered: v1.length, v1False: v1.filter((m) => isFalse(m.objectiveId)).length,
    moves: moveCounts, effects: EFFECTS,
  };
}

// ------------------------------------------------------------------------------------------------ report
const pct = (x: number | null | undefined) => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 1000) / 10}%`);
function forgetLine(runs: LearnerRun[]): string {
  const b = runs.filter((r) => r.condition === 'B' && r.kind === 'bkt' && typeof r.forgetFactor === 'number');
  const m = (xs: number[]) => (xs.length ? (xs.reduce((a, x) => a + x, 0) / xs.length).toFixed(2) : 'n/a');
  const fast = b.filter((r) => (r.trueH ?? 99) < 6).map((r) => r.forgetFactor as number);
  const mid = b.filter((r) => (r.trueH ?? 0) >= 6 && (r.trueH ?? 0) < 15).map((r) => r.forgetFactor as number);
  const slow = b.filter((r) => (r.trueH ?? 0) >= 15).map((r) => r.forgetFactor as number);
  return `mean ${m(fast)} for fast forgetters (true H 3-5 days, n ${fast.length}), ${m(mid)} for middle (7-11, n ${mid.length}), ${m(slow)} for slow (15-25, n ${slow.length})`;
}
function falseList(runs: LearnerRun[], k: 'statusFalseSkills' | 'falseSkills'): string {
  const n = new Map<string, number>();
  for (const r of runs) for (const sk of r[k] ?? []) { const key = `${r.condition}:${sk}`; n.set(key, (n.get(key) ?? 0) + 1); }
  const rows = [...n].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, c]) => `${key} ×${c}`);
  return rows.length ? rows.join(', ') : 'none';
}
function moveLine(runs: LearnerRun[]): string {
  const n: Record<string, number> = {};
  for (const r of runs) if (r.condition === 'B') for (const [k, v] of Object.entries(r.moves ?? {})) n[k] = (n[k] ?? 0) + v;
  const total = Object.values(n).reduce((a, x) => a + x, 0);
  return total ? Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v / total)}`).join(', ') : 'n/a';
}
const f3 = (x: number | null | undefined) => (x === null || x === undefined ? 'n/a' : x.toFixed(3));
const est = (e: { value: number | null; lo: number | null; hi: number | null }) => (e.value === null ? 'n/a' : `${f3(e.value)} [${f3(e.lo)}, ${f3(e.hi)}]`);
function mdTable(t: Table): string {
  const lines = ['| Metric | B (with KT) | A0 (plain tutor) | A1 (ENARA today) | Target |', '|---|---|---|---|---|'];
  const target: Record<string, string> = { retention30: 'PRIMARY: B > A0, A1 (intervals apart)', recoveryError: `B < ${TARGETS.recoveryError}`, auc: `B ≥ ${TARGETS.auc}`, falseMasteryStatus: `B < ${TARGETS.falseMastery * 100}%`, falseMastery: 'reported (P ≥ 0.95 now)', falseMasteryStatusAll: 'reported', turnsPerMastered: 'B < A0, A1 (apart)', retention7: 'B > A0, A1 (apart)', nextItemCorrect: 'B > A0, A1 (apart)', brier: 'reported', turnsOnKnown: 'reported', reviewShare: 'reported' };
  const order = ['retention30', ...Object.keys(METRICS).filter((k) => k !== 'retention30')];
  for (const [k, m] of order.map((k) => [k, METRICS[k]] as const)) lines.push(`| ${m.label} | ${est(t[k].B)} | ${est(t[k].A0)} | ${est(t[k].A1)} | ${target[k] ?? ''} |`);
  return lines.join('\n');
}

// ------------------------------------------------------------------------------------------------ run
async function main() {
  const subjects = loadSubjects(arg('subjects')?.split(',').map((x) => x.trim()).filter(Boolean));
  if (!subjects.length) throw new Error(`no subject fixtures in ${FIXTURES}`);
  const jobs = subjects.flatMap((s) => [
    ...Array.from({ length: N_BKT }, (_, i) => ({ s, key: `${s.subjectId}-bkt-${String(i + 1).padStart(2, '0')}`, kind: 'bkt' as const })),
    ...Array.from({ length: N_CONT }, (_, i) => ({ s, key: `${s.subjectId}-cont-${String(i + 1).padStart(2, '0')}`, kind: 'continuous' as const })),
  ]);
  const turnsTotal = jobs.length * RUN_CONDITIONS.length * SESSION_DAYS.length * TURNS;
  const openShare = subjects.reduce((a, s) => a + s.skills.flatMap((k) => k.items).filter((i) => i.format === 'free_response').length / Math.max(1, s.skills.flatMap((k) => k.items).length), 0) / subjects.length;
  const plan = { learners: jobs.length, conditions: RUN_CONDITIONS.length, turns: turnsTotal, tutorCalls: turnsTotal, graderCalls: Math.round(turnsTotal * openShare), voiceCalls: turnsTotal, voiceUsdEstimate: Math.round(((turnsTotal * 450 * VOICE_PRICE.in + turnsTotal * 120 * VOICE_PRICE.out) / 1e6) * 100) / 100 };
  console.log('plan', JSON.stringify(plan));
  if (ESTIMATE_ONLY) return;
  mkdirSync(OUT, { recursive: true });
  await setupVoice();
  console.log(`learner voice: ${voiceStatus}`);
  PW_HASH = bcrypt.hashSync('sim-password-not-secret', 4);
  const endpoint = await startShim();
  Object.assign(process.env, {
    NODE_ENV: 'test', JWT_SECRET: 'sim-jwt-secret-32-characters-minimum-x', JWT_EXPIRES_IN: '2h', JWT_ISSUER: 'enara-backend', JWT_AUDIENCE: 'enara-platform',
    INGEST_HMAC_SECRET: 'sim-hmac-secret-32-characters-minimum-x', CORS_ALLOWED_ORIGINS: 'http://localhost:5173', AWS_S3_BUCKET: '', TRUST_PROXY: 'false', SERVE_LOCAL_UPLOADS: 'false',
    // The tutor and the grader are the DeepSeek adapter only (the placeholder only marks the direct model as configured).
    ANTHROPIC_API_KEY: 'unused-by-the-simulation', TUTOR_LLM_PROVIDER: 'deepseek', TUTOR_LLM_ENDPOINT: endpoint, TUTOR_LLM_API_KEY: 'local-shim-no-secret', TUTOR_LLM_MODEL: flag('TUTOR_LLM_MODEL') || 'sim-model',
    LOGIN_RATE_LIMIT_MAX: '100000', API_RATE_LIMIT_MAX: '100000', LOG_LEVEL: 'error', ENARA_ENGINE_V2: BASE_V2.join(','),
    // Knowledge tracing: shadow for A0 and A1 (nothing reads it there; it gives the comparison numbers), on for B.
    KT_ENGINE: 'shadow', KT_ENGINE_ON_SCHOOLS: SCHOOL.B,
    // The session-plan variant and the default half-life (gate 2 tuning); the engine's rules are the same in every condition.
    KT_TUNING: JSON.stringify({ ...TUNING, defaultH: DEFAULT_H }), KT_SESSION_TURNS: String(TURNS),
  });
  for (const k of ['ENARA_ORCHESTRATOR_URL', 'ENARA_API_KEY', 'AI_ENGINE_URL', 'DATABASE_URL', 'AI_PAUSED', 'AI_TEST_SPEND_CAP_USD', 'AI_TEST_SPEND_ID']) delete process.env[k];
  if (!process.env.MONGODB_URI) { const { MongoMemoryServer } = await import('mongodb-memory-server'); process.env.MONGODB_URI = (await MongoMemoryServer.create()).getUri('kt_sim'); }
  const mongoose = (await import('mongoose')).default;
  (await import('../config/env')).resetConfigForTests();
  await mongoose.connect(process.env.MONGODB_URI!);
  await mongoose.connection.db!.dropDatabase();
  const M: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const nm of ['User', 'Institution', 'CourseInstance', 'Student', 'StudentCredit', 'Batch', 'Curriculum', 'LearningObjective', 'TutorSession']) M[nm] = (await import(`../models/${nm}`))[nm];
  M.Assessment = (await import('../models/Assessment')).Assessment;
  const { KtLedgerRow, KtMasteryState } = await import('../models/KtLedger');
  await KtLedgerRow.createIndexes(); await KtMasteryState.createIndexes();
  await seedSchool(M, subjects);
  // The sim's three schools are not real schools: the per-school AI attempt cap (an abuse guard, 600 a minute) would refuse a fast
  // canned run's tutor replies and so change what the hidden learners hear. It is lifted for the sim's own throwaway database only.
  // The counters live in the throwaway database's rate_limits collection; the sim clears its own schools' counters every 2 seconds.
  const clearLimits = setInterval(() => { void mongoose.connection.db!.collection('rate_limits').deleteMany({ _id: { $regex: /^(ai-gateway-inst|tutor-inst|tutor-user):/ } } as never).catch(() => undefined); }, 2000);
  clearLimits.unref();
  const app = (await import('../app')).createApp();
  const server = http.createServer(app); await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // The app's own per-minute AI limits apply to the simulated learners too; a canned (fast) run waits and retries instead of failing.
  const api = async (p: string, token: string | null, body?: unknown) => {
    for (let attempt = 1; ; attempt += 1) {
      const r = await fetch(`${base}${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const t = await r.text();
      if (r.status === 429 && attempt < 30) { await new Promise((res) => setTimeout(res, 2000 + 1000 * Math.min(attempt, 10))); continue; }
      if (!r.ok) throw new Error(`${p} -> ${r.status}: ${t.slice(0, 300)}`);
      return JSON.parse(t);
    }
  };
  const ctx: Ctx = { M, api };
  const runs: LearnerRun[] = [];
  const errors: { learner: string; condition: string; error: string }[] = [];
  const work = jobs.flatMap((j) => RUN_CONDITIONS.map((c) => ({ ...j, c })));
  let next = 0; let done = 0;
  const t0 = Date.now();
  const worker = async () => {
    while (next < work.length) {
      const w = work[next++];
      const profile = makeLearner(w.key, w.kind, w.s.skills.map((k) => ({ id: k.id, prerequisites: k.prerequisites })), seedOf(SEED, w.key, 'profile'));
      try { runs.push(await runLearner(ctx, w.s, profile, w.c)); } catch (e) { errors.push({ learner: w.key, condition: w.c, error: String(e).slice(0, 300) }); }
      done += 1;
      if (done % 10 === 0 || done === work.length) console.log(`progress ${done}/${work.length} (${Math.round((Date.now() - t0) / 1000)} s; failures ${usage.failures}; errors ${errors.length})`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, CONCURRENCY) }, worker));

  const minutes = Math.round((Date.now() - t0) / 60000);
  if (DUMP_LEDGER) {
    const rows = await KtLedgerRow.find({ kind: 'evidence', replay_run_id: 'live' }).select('learner_id skill_id occurred_at score confidence support item_format params').lean();
    writeFileSync(path.join(OUT, 'ledger.json'), JSON.stringify(rows.map((r) => ({ l: r.learner_id, k: r.skill_id, t: new Date(r.occurred_at).getTime(), s: r.score, c: r.confidence, h: r.support, f: r.item_format, g: r.params.G }))));
  }
  writeFileSync(path.join(OUT, 'runs.json'), JSON.stringify({ runs, errors, usage, voiceStatus, minutes, subjects: subjects.map((x) => x.subjectId) }));
  writeReport(subjects.map((x) => x.subjectId), runs, errors, usage, voiceStatus, minutes);
  server.close(); await mongoose.disconnect();
  process.exit(0);
}

/** Tables, gate and report for a set of runs (one job, or several merged with --merge). */
function writeReport(subjectIds: string[], runs: LearnerRun[], errors: { learner: string; condition: string; error: string }[], u: typeof usage, voiceLine: string, minutes: number) {
  const subjects = subjectIds.map((subjectId) => ({ subjectId }));
  // Tables: BKT learners (the gate) and continuous learners, per subject and overall.
  const res = { bkt: {} as Record<string, Table>, continuous: {} as Record<string, Table> };
  for (const kind of ['bkt', 'continuous'] as const) {
    const rk = runs.filter((x) => x.kind === kind);
    if (!rk.length) continue;
    for (const s of subjects) res[kind][s.subjectId] = table(rk.filter((x) => x.subject === s.subjectId));
    res[kind].overall = table(rk);
  }
  const g = res.bkt.overall ? gate(res.bkt.overall) : { pass: false, checks: [] };
  const date = new Date().toISOString().slice(0, 10);
  const config = { date, fake: FAKE, seed: SEED, variant: VARIANT, tuning: TUNING, fittedParams: PARAMS_FILE ? Object.keys(FITTED).length : 0, defaultH: DEFAULT_H, spacing: SPACING, forgetting: FORGETTING, effects: EFFECTS, conditionsRun: RUN_CONDITIONS, baseOverload: BASE_OVERLOAD, subjects: subjects.map((s) => s.subjectId), learnersPerSubject: { bkt: N_BKT, continuous: N_CONT }, sessionDays: SESSION_DAYS, turnsPerSession: TURNS, tExplainShare: T_EXPLAIN_SHARE, tutorModel: flag('TUTOR_LLM_MODEL'), voice: voiceLine, switches: BASE_V2.join(','), conditions: { A0: 'plain tutor, same model, course materials only', A1: 'ENARA today (real route, KT off, adaptive mastery context off; next skill by mastery-v1)', B: 'ENARA with KT on (session plan)' } };
  const cost = { ...u, voiceUsd: Math.round(((u.voiceIn * VOICE_PRICE.in + u.voiceOut * VOICE_PRICE.out) / 1e6) * 100) / 100, minutes };
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ config, cost, gate: g, tables: res, errors, runs: runs.map(({ answers, ...rest }) => ({ ...rest, answers: answers.length })) }, null, 1));
  writeFileSync(path.join(OUT, 'answers.json'), JSON.stringify(runs.map((x) => ({ learner: x.learner, condition: x.condition, answers: x.answers }))));
  const md = [
    `# Knowledge tracing gate run (${date})${FAKE ? ' (FAKE: canned tutor replies)' : ''}: variant ${VARIANT}${Object.keys(TUNING_EXTRA).length ? ` + ${JSON.stringify(TUNING_EXTRA)}` : ''}, default H ${DEFAULT_H} days, spacing effect ${SPACING ? 'on' : 'off'}, ${FORGETTING} forgetting, seed ${SEED}`,
    '',
    `- **Gate (BKT learners, overall): ${g.pass ? 'PASS' : 'NOT PASSED'}**`,
    ...g.checks.map((c) => `  - ${c.pass === true ? 'pass' : c.pass === false ? 'FAIL' : 'n/a'}: ${c.name} (${c.detail})`),
    `- Turns on a skill the learner already knew: ${['B', 'A1', 'A0'].map((c) => `${c} ${pct(res.bkt.overall?.turnsOnKnown?.[c as Condition]?.value)}`).join(', ')} (BKT learners). Review turns in B: ${pct(res.bkt.overall?.reviewShare?.B?.value)}.`,
    `- Per-learner forgetting factor in B (BKT learners; 1 = off or no reviews yet): ${forgetLine(runs)}.`,
    `- Skills wrongly called mastered (lasting status, all learners): ${falseList(runs, 'statusFalseSkills')}. By P ≥ 0.95 now: ${falseList(runs, 'falseSkills')}.`,
    `- Learners: ${new Set(runs.filter((x) => x.kind === 'bkt').map((x) => x.learner)).size} BKT + ${new Set(runs.filter((x) => x.kind === 'continuous').map((x) => x.learner)).size} non-BKT in all (settings: ${N_BKT} + ${N_CONT} per subject); subjects ${subjects.map((s) => s.subjectId).join(', ')}; ${SESSION_DAYS.length} sessions (days ${SESSION_DAYS.join(', ')}) × ${TURNS} turns; seed ${SEED}.`,
    `- Teaching-move effects: ${EFFECTS} (simulation assumptions, ktSim/hidden.ts). Conditions run: ${RUN_CONDITIONS.join(', ')}. Moves in B: ${moveLine(runs)}.`,
    `- Tutor model: ${flag('TUTOR_LLM_MODEL')} in every condition. Learner voice: ${voiceLine}. Hidden learning from explanations: T_explain = ${T_EXPLAIN_SHARE} × T.`,
    `- Calls: tutor/grader model ${u.tutorCalls} (open-answer grades ${u.graderCalls}), voice ${u.voiceCalls} (≈ $${cost.voiceUsd}); failures ${u.failures}; errors ${errors.length}; ${minutes} min. Model calls whose tutor context carried the knowledge-tracing plan (B only): ${u.ktContextTurns}.`,
    '',
    '## BKT learners, overall (95% bootstrap intervals over learners)',
    '',
    res.bkt.overall ? mdTable(res.bkt.overall) : 'n/a',
    '',
    ...subjects.flatMap((s) => [`## BKT learners: ${s.subjectId}`, '', res.bkt[s.subjectId] ? mdTable(res.bkt[s.subjectId]) : 'n/a', '']),
    '## Non-BKT learners (slow continuous learning), overall',
    '',
    'Recovery error is n/a for them (no true BKT parameters). Their hidden 0/1 state for the Brier score is mastery ≥ 0.5; "mastered" is ≥ 0.8.',
    '',
    res.continuous.overall ? mdTable(res.continuous.overall) : 'n/a',
    '',
    ...subjects.flatMap((s) => [`### Non-BKT learners: ${s.subjectId}`, '', res.continuous[s.subjectId] ? mdTable(res.continuous[s.subjectId]) : 'n/a', '']),
    '## Notes',
    '',
    '- Recovery error is measured against an oracle BKT that knows each learner\'s true parameters and sees the same evidence (owner change 1); it also knows the explanations happened. ENARA learns only from answers in Phase 1, so part of the gap is the explanations it does not see.',
    '- PRIMARY outcome: expected unaided correctness over ALL the subject\'s skills at +30 days after the last session, with the same turns in every condition. A "B beats" check passes only when the 95% intervals do not overlap (a tie is a tie).',
    `- Spacing effect ${SPACING ? 'ON: a successful unaided recall of a known skill at or after its due time lengthens its hidden half-life by 1.5×' : 'OFF: hidden half-lives never change, so review can only help by relearning'}.`,
    '- mastery-v1 is scored on the same answers as BKT (its estimate as P; its "mastered" status for false mastery).',
    '- Turns per newly mastered skill: all turns divided by the skills that were not known at the start and were known at the end (lower is better).',
    '- Language-error routing: n/a until Phase 2.',
  ].join('\n');
  writeFileSync(path.join(OUT, 'report.md'), md);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`, { flag: 'a' });
}

/** --merge dir1,dir2: one report from several jobs' runs.json (the real run splits by subject). */
function merge(dirs: string[]) {
  const parts = dirs.map((d) => JSON.parse(readFileSync(path.join(d, 'runs.json'), 'utf8')) as { runs: LearnerRun[]; errors: { learner: string; condition: string; error: string }[]; usage: typeof usage; voiceStatus: string; minutes: number; subjects: string[] });
  const u = { ...usage };
  for (const p of parts) for (const k of Object.keys(u) as (keyof typeof usage)[]) u[k] += p.usage[k] ?? 0;
  const voices = [...new Set(parts.map((p) => p.voiceStatus))].join('; ');
  mkdirSync(OUT, { recursive: true });
  writeReport(parts.flatMap((p) => p.subjects), parts.flatMap((p) => p.runs), parts.flatMap((p) => p.errors), u, voices, Math.max(...parts.map((p) => p.minutes)));
}
if (require.main === module) {
  const m = arg('merge');
  if (m) merge(m.split(',').map((x) => x.trim()).filter(Boolean));
  else void main().catch((e) => { console.error(e); process.exit(1); });
}

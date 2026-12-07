import { DEMO_LIMITS, isDemoSessionInstitution } from '../config/demo';
import mongoose from 'mongoose';
import { getConfig } from '../config/env';
import { AppError } from '../middleware/errorHandler';
import { recordAlert } from './auditTrail';
import { AiControl, BudgetCounter, BudgetReservation, OrgBudget, type IBudgetReservation } from '../models/OrgBudget';
import { logger, serializeError } from '../utils/logging';

// AI spend protection (4Level1 plan, P0d). Before each provider attempt the
// gateway reserves a conservative upper bound against the school's caps; after
// the attempt (and its usage_ledger row) the reservation is settled. The
// ledger stays append-only: reservations and counters live here.
//
// Policy, in order:
//  - Global (ai_controls or AI_PAUSED) or school pause blocks non-grading AI.
//  - Schools without enforcementEnabled are not capped (existing behaviour).
//  - The bound is the catalogue price of the call's limits; without one, the
//    school's configured `maxReservationUsdPerCall[provider:feature]`; without
//    that, a non-grading call is refused before the provider is called.
//  - Day, month and per-user caps are reserved atomically (conditional $inc).
//  - Settling: a known cost refunds the unused part; an unknown cost (provider
//    error, cancellation, unpriced usage) keeps the whole reservation as
//    "unknown exposure", never as free.
//  - Grading is never refused for budget: ordinary caps first, then the
//    grading allowance (warn alert), then an uncapped emergency overrun
//    (error alert). So the caps are not absolute for grading.
//  - Settings that cannot be read (outage, cold start, duplicate rows) are
//    never taken as "not enforced": non-grading calls fail closed with
//    AI_BUDGET_UNAVAILABLE before the provider is called. Settings read in
//    the last BUDGET_SETTINGS_MAX_STALE_MS may stand in during an outage.
//    Counter-write failures for an enforced school also fail closed.
//  - Grading always proceeds. If its policy cannot be read it runs as a
//    recorded emergency exposure (critical alert); if even that cannot be
//    written, a critical log carries the exposure.
//  - Test-spend cap (P14.2, AI_TEST_SPEND_CAP_USD): one cumulative counter for
//    every attempt in a deployment test window, grading included, reserved
//    before the school policy. Independent of school caps, the grading
//    exemption and pauses; it fails closed (unbounded calls, store failures)
//    for every feature. Unknown cost keeps the whole reservation, as above.

export const GRADING_FEATURES = new Set(['ai_grading']);
// Live avatar calls are not held under the staging test-spend cap (owner
// decision 2026-11-01: "no cap running for the live avatar"). This covers
// everything a call uses: the Anam session, the tutor's spoken replies, the
// on-screen visuals and ElevenLabs listening/speaking. School budgets, pauses
// and rate limits still apply; usage is still recorded.
export const LIVE_AVATAR_FEATURES = new Set(['avatar_session', 'avatar_visual', 'tutor_voice', 'stt', 'tts']);
// Speaking exams are not held under the cap either (owner decision
// 2026-11-01): reply transcription, the examiner's voice and its questions.
// Grading of the answers is ordinary grading and stays under the cap.
export const SPEAKING_EXAM_FEATURES = new Set(['speaking_exam_stt', 'speaking_exam_tts', 'conversation_exam']);
const TEST_SPEND_EXEMPT = new Set([...LIVE_AVATAR_FEATURES, ...SPEAKING_EXAM_FEATURES]);
// Our own served models are not held under the test-spend cap either (owner, 7 Dec 2026: the cap had filled and blocked the tutor
// for testers). They run on our Modal GPUs, which bill per container-second, not per call: our voice (enara_voice), our avatar room
// (avatar_gateway) and, decided by the gateway (aiGateway.ownServedCall, `ownServed`), our main tutor model (Gemma). Paid providers
// (Anthropic, ElevenLabs, Anam, the DeepSeek fallback, orchestrator, ingestion engine) stay capped. School budgets, pauses and rate
// limits still apply, and usage is still recorded.
export const OWN_SERVED_PROVIDERS: ReadonlySet<string> = new Set(['enara_voice', 'avatar_gateway']);
// Operations with no catalogue price or reported usage (P0c).
export const UNKNOWN_PRICED_TOOLS = ['anam:avatar_session', 'elevenlabs:stt', 'elevenlabs:speaking_exam_stt', 'orchestrator:tutor_chat', 'ingestion_engine:curriculum_ingestion'];
/** Per-call ceilings that apply when the school configured none for the tool. Our own avatar room (the avatar gateway, no Anam)
 *  has no provider price per minute: its voice and its tutor model are metered on their own rows, so the room itself holds only a
 *  small ceiling (a school can still set its own `avatar_gateway:avatar_session`). */
export const DEFAULT_PER_CALL_BOUNDS: Readonly<Record<string, number>> = { 'avatar_gateway:avatar_session': 0.05 };
const perCallBound = (bounds: Record<string, number> | undefined, tool: string): number | undefined => bounds?.[tool] ?? DEFAULT_PER_CALL_BOUNDS[tool];
export const ALERT_THRESHOLDS = [50, 80, 100] as const;
const DEFAULT_RESERVATION_TTL_MS = 30 * 60 * 1000;
const CONFIG_CACHE_MS = 15_000;
const MICROS = 1_000_000;

export class AiBudgetError extends AppError {
  constructor(code: 'AI_BUDGET_EXCEEDED' | 'AI_PAUSED' | 'AI_BUDGET_POLICY_MISSING' | 'AI_BUDGET_UNAVAILABLE' | 'AI_TEST_SPEND_CAP') {
    const messages = {
      AI_BUDGET_EXCEEDED: ["This school's AI allowance for now has been reached. Please try again later.", 429],
      AI_PAUSED: ['AI features are paused right now.', 503],
      AI_BUDGET_POLICY_MISSING: ['This AI feature is not enabled for this school yet.', 403],
      AI_BUDGET_UNAVAILABLE: ['AI features are temporarily unavailable. Please try again shortly.', 503],
      AI_TEST_SPEND_CAP: ['The AI testing limit for this environment has been reached.', 429],
    } as const;
    super(messages[code][0], messages[code][1], code);
  }
}
export const BUDGET_ERROR_CODES = new Set(['AI_BUDGET_EXCEEDED', 'AI_PAUSED', 'AI_BUDGET_POLICY_MISSING', 'AI_BUDGET_UNAVAILABLE', 'AI_TEST_SPEND_CAP']);

interface BudgetConfig {
  enforcementEnabled: boolean;
  aiPaused: boolean;
  dailyCapUsd?: number;
  monthlyCapUsd?: number;
  perUserDailyCapUsd?: number;
  gradingAllowanceUsd?: number;
  maxReservationUsdPerCall: Record<string, number>;
}
const budgetCache = new Map<string, { at: number; config: BudgetConfig | null }>();
let globalCache: { at: number; paused: boolean } | undefined;

export function forgetAiBudgetCache(institutionId?: string) {
  if (institutionId) budgetCache.delete(institutionId);
  else budgetCache.clear();
  globalCache = undefined;
}

// Settings are re-read after CONFIG_CACHE_MS. If a re-read fails, settings
// read successfully within MAX_STALE_MS are still used (so a pause or cap
// change can be missed for at most this long during an outage); older or
// missing settings make the policy unavailable, and non-grading calls fail
// closed. A failed read never counts as "not enforced".
export const BUDGET_SETTINGS_MAX_STALE_MS = 60_000;

const connected = () => mongoose.connection.readyState === 1;
// Once this process has connected to the database, budget settings must be
// readable: a later disconnect or failed read is an outage, never "off".
// Both serving entry points (index.ts, vercel.ts) connect before serving any
// request, so this holds for every served call. A process that never
// connected (offline tools, unit tests) has no budget store and nothing is
// enforced, as before P0d.
let everConnected = mongoose.connection.readyState === 1;
mongoose.connection.on('open', () => {
  everConnected = true;
});
const storeRequired = () => everConnected || mongoose.connection.readyState === 1;

const lastAlert = new Map<string, number>();
function storeAlert(event: string, meta: Record<string, unknown>) {
  const key = `${event}:${String(meta.institutionId ?? meta.what ?? '')}`;
  if (Date.now() - (lastAlert.get(key) ?? 0) < 60_000) return;
  lastAlert.set(key, Date.now());
  logger.error(event, { severity: 'critical', ...meta });
  void recordAlert(event, 'critical', { scope: String(meta.what ?? meta.institutionId ?? '') }, typeof meta.institutionId === 'string' ? meta.institutionId : undefined);
}

interface PolicyRead<T> {
  value: T;
  available: boolean; // false: unknown, the caller must not assume "off"
}

async function globalPaused(): Promise<PolicyRead<boolean>> {
  if (getConfig().aiPaused) return { value: true, available: true };
  const now = Date.now();
  if (globalCache && now - globalCache.at < CONFIG_CACHE_MS) return { value: globalCache.paused, available: true };
  if (!connected() && !storeRequired()) return { value: false, available: true };
  try {
    if (!connected()) throw new Error('database not connected');
    const doc = await AiControl.findById('global').lean();
    globalCache = { at: Date.now(), paused: doc?.aiPaused === true };
    return { value: globalCache.paused, available: true };
  } catch (error) {
    if (globalCache && now - globalCache.at < BUDGET_SETTINGS_MAX_STALE_MS) {
      logger.warn('ai_budget_stale_settings_used', { what: 'global_controls', ageMs: now - globalCache.at });
      return { value: globalCache.paused, available: true };
    }
    storeAlert('ai_budget_settings_unavailable', { what: 'global_controls', error: serializeError(error) });
    return { value: false, available: false };
  }
}

async function schoolConfig(institutionId: string): Promise<PolicyRead<BudgetConfig | null>> {
  const now = Date.now();
  const cached = budgetCache.get(institutionId);
  if (cached && now - cached.at < CONFIG_CACHE_MS) return { value: cached.config, available: true };
  if (!connected() && !storeRequired()) return { value: null, available: true };
  try {
    if (!connected()) throw new Error('database not connected');
    const docs = await OrgBudget.find({ institutionId }).limit(2).lean();
    // Two policies for one school means the unique index is missing: refuse
    // to guess which one applies.
    if (docs.length > 1) {
      storeAlert('ai_budget_duplicate_policy', { institutionId });
      throw new Error('duplicate org_budgets rows');
    }
    const doc = docs[0];
    const config: BudgetConfig | null = doc
      ? {
          enforcementEnabled: doc.enforcementEnabled === true,
          aiPaused: doc.aiPaused === true,
          dailyCapUsd: doc.dailyCapUsd,
          monthlyCapUsd: doc.monthlyCapUsd,
          perUserDailyCapUsd: doc.perUserDailyCapUsd,
          gradingAllowanceUsd: doc.gradingAllowanceUsd,
          maxReservationUsdPerCall: Object.fromEntries(
            doc.maxReservationUsdPerCall instanceof Map ? doc.maxReservationUsdPerCall : Object.entries(doc.maxReservationUsdPerCall ?? {}),
          ),
        }
      : null;
    budgetCache.set(institutionId, { at: Date.now(), config });
    return { value: config, available: true };
  } catch (error) {
    if (cached && now - cached.at < BUDGET_SETTINGS_MAX_STALE_MS) {
      logger.warn('ai_budget_stale_settings_used', { what: 'org_budget', institutionId, ageMs: now - cached.at });
      return { value: cached.config, available: true };
    }
    storeAlert('ai_budget_settings_unavailable', { what: 'org_budget', institutionId, error: serializeError(error) });
    return { value: null, available: false };
  }
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const month = (d: Date) => d.toISOString().slice(0, 7);
const toMicros = (usd: number) => Math.ceil(usd * MICROS);

interface CounterSpec {
  id: string;
  capMicros: number;
  window: 'day' | 'month' | 'user_day' | 'grading' | 'grading_emergency' | 'test_spend';
  expiresAt: Date;
}

function standardCounters(inst: string, cfg: BudgetConfig, userId: string | undefined, now: Date): CounterSpec[] {
  const out: CounterSpec[] = [];
  const in40d = new Date(now.getTime() + 40 * 86400_000);
  const in400d = new Date(now.getTime() + 400 * 86400_000);
  if (cfg.dailyCapUsd !== undefined) out.push({ id: `${inst}:day:${day(now)}`, capMicros: toMicros(cfg.dailyCapUsd), window: 'day', expiresAt: in40d });
  if (cfg.monthlyCapUsd !== undefined) out.push({ id: `${inst}:month:${month(now)}`, capMicros: toMicros(cfg.monthlyCapUsd), window: 'month', expiresAt: in400d });
  if (cfg.perUserDailyCapUsd !== undefined && userId) out.push({ id: `${inst}:user:${userId}:day:${day(now)}`, capMicros: toMicros(cfg.perUserDailyCapUsd), window: 'user_day', expiresAt: in40d });
  return out;
}

// Atomically adds `amount` to a counter only if it stays within the cap.
async function reserveOn(inst: string, c: CounterSpec, amount: number): Promise<boolean> {
  await BudgetCounter.updateOne(
    { _id: c.id },
    { $setOnInsert: { institutionId: inst, committedMicros: 0, settledMicros: 0, unknownMicros: 0, alerts: [], expiresAt: c.expiresAt } },
    { upsert: true },
  ).catch((error) => {
    if ((error as { code?: number }).code !== 11000) throw error;
  });
  const res = await BudgetCounter.updateOne({ _id: c.id, committedMicros: { $lte: c.capMicros - amount } }, { $inc: { committedMicros: amount } });
  return res.modifiedCount === 1;
}

async function addUncapped(inst: string, id: string, amount: number, expiresAt: Date) {
  await BudgetCounter.updateOne(
    { _id: id },
    { $inc: { committedMicros: amount }, $setOnInsert: { institutionId: inst, settledMicros: 0, unknownMicros: 0, alerts: [], expiresAt } },
    { upsert: true },
  );
}

async function checkAlerts(inst: string, counters: CounterSpec[]) {
  for (const c of counters) {
    if (!c.capMicros) continue;
    const doc = await BudgetCounter.findById(c.id).select('committedMicros').lean();
    if (!doc) continue;
    const pct = (doc.committedMicros / c.capMicros) * 100;
    for (const t of ALERT_THRESHOLDS) {
      if (pct < t) continue;
      const res = await BudgetCounter.updateOne({ _id: c.id, alerts: { $ne: String(t) } }, { $addToSet: { alerts: String(t) } });
      if (res.modifiedCount === 1) {
        // Internal admin alert: no amounts, prompts or user content.
        (t === 100 ? logger.error : logger.warn)('ai_budget_alert', { institutionId: inst, window: c.window, threshold: t });
        void recordAlert(t === 100 ? 'ai_budget_cap_reached' : 'ai_budget_threshold', t === 100 ? 'critical' : 'warning', { scope: c.id, window: c.window, threshold: t }, inst === TEST_SPEND_TENANT ? undefined : inst);
      }
    }
  }
}

export interface BudgetTicket {
  key: string;
  state: 'unmetered' | 'reserved';
  kind?: IBudgetReservation['kind'];
  // A test-spend reservation (key + ':test_spend') is held for this attempt.
  testSpend?: boolean;
  // Our own served model was asked (no test-spend reservation); a paid fallback answer is counted after the fact.
  ownServed?: boolean;
}

export interface ReserveInput {
  key: string; // unique per provider attempt
  feature: string;
  provider: string;
  institutionId?: string;
  userId?: string;
  upperBoundUsd?: number | null;
  ttlMs?: number;
  now?: Date;
  // Our own served model answers this call (aiGateway.ownServedCall): not held under the test-spend cap.
  ownServed?: boolean;
}

// Grading whose budget cannot be checked still runs; its exposure is recorded
// as an uncapped emergency reservation (kept as unknown unless settled with a
// known cost). If that cannot be written either, a critical log carries it.
async function recordGradingEmergency(input: ReserveInput, inst: string, bound: number | null | undefined, reason: string): Promise<BudgetTicket> {
  const now = input.now ?? new Date();
  const amount = typeof bound === 'number' && Number.isFinite(bound) ? toMicros(bound) : 0;
  const id = `${inst}:grading_emergency:${month(now)}`;
  try {
    if (!connected()) throw new Error('database not connected');
    await BudgetReservation.create({
      _id: input.key, institutionId: inst, userId: input.userId, feature: input.feature, provider: input.provider,
      kind: 'grading_emergency', amountMicros: amount, counters: [id], status: 'reserved', createdAt: now,
      expiresAt: new Date(now.getTime() + (input.ttlMs ?? DEFAULT_RESERVATION_TTL_MS)),
    }).catch((error) => {
      if ((error as { code?: number }).code !== 11000) throw error;
    });
    await addUncapped(inst, id, amount, new Date(now.getTime() + 400 * 86400_000));
    logger.error('ai_budget_grading_emergency', { institutionId: inst, feature: input.feature, reason, severity: 'critical' });
    return { key: input.key, state: 'reserved', kind: 'grading_emergency' };
  } catch (error) {
    logger.error('ai_budget_grading_exposure_unrecorded', { institutionId: inst, feature: input.feature, key: input.key, reason, boundMicros: amount, severity: 'critical', error: serializeError(error) });
    return { key: input.key, state: 'unmetered' };
  }
}

// Not a school: test-spend counters and reservations carry this tenant id, so
// school budget views never list them.
export const TEST_SPEND_TENANT = '__test_spend__';
const testSpendKey = (key: string) => `${key}:test_spend`;

// The environment-wide test-spend counter (P22). AI_TEST_SPEND_ID names a
// test window for reporting, but the cap is enforced on this one counter,
// which a new ID never resets: spend is cumulative for the whole staging
// environment. It is created once, seeded with everything already committed
// under earlier spend IDs. Only scripts/resetTestSpendWindow.ts, run by an
// operator with recorded owner approval and reconciliation evidence, may
// start a new environment window.
export const TEST_SPEND_ENVIRONMENT_COUNTER = 'test_spend:__environment__';

async function ensureEnvironmentCounter(): Promise<void> {
  if (await BudgetCounter.exists({ _id: TEST_SPEND_ENVIRONMENT_COUNTER })) return;
  const earlier = await BudgetCounter.find({ _id: { $regex: '^test_spend:', $ne: TEST_SPEND_ENVIRONMENT_COUNTER }, institutionId: TEST_SPEND_TENANT })
    .select('committedMicros settledMicros unknownMicros').lean();
  const sum = (f: 'committedMicros' | 'settledMicros' | 'unknownMicros') => earlier.reduce((n, c) => n + Math.max(0, Number(c[f] ?? 0)), 0);
  await BudgetCounter.updateOne(
    { _id: TEST_SPEND_ENVIRONMENT_COUNTER },
    { $setOnInsert: { institutionId: TEST_SPEND_TENANT, committedMicros: sum('committedMicros'), settledMicros: sum('settledMicros'), unknownMicros: sum('unknownMicros'), alerts: [], expiresAt: new Date(Date.now() + 10 * 365 * 86400_000) } },
    { upsert: true },
  ).catch((error) => {
    if ((error as { code?: number }).code !== 11000) throw error;
  });
}

// Reserves the attempt's bound on the deployment's cumulative test-spend
// counter. Returns the reservation key, or undefined when no cap is set.
async function reserveTestSpend(input: ReserveInput): Promise<string | undefined> {
  // Demo sessions have their own monthly ceiling instead of the test cap.
  if (isDemoSessionInstitution(input.institutionId)) return reserveDemoSpend(input);
  const cap = getConfig().aiTestSpend;
  if (!cap) return undefined;
  if (TEST_SPEND_EXEMPT.has(input.feature)) {
    logger.info(LIVE_AVATAR_FEATURES.has(input.feature) ? 'ai_test_spend_exempt_live_avatar' : 'ai_test_spend_exempt_speaking_exam', { feature: input.feature, provider: input.provider });
    return undefined;
  }
  if (input.ownServed || OWN_SERVED_PROVIDERS.has(input.provider)) {
    logger.info('ai_test_spend_exempt_own_served', { feature: input.feature, provider: input.provider });
    return undefined;
  }
  const key = testSpendKey(input.key);
  let bound = typeof input.upperBoundUsd === 'number' && Number.isFinite(input.upperBoundUsd) ? input.upperBoundUsd : undefined;
  try {
    if (bound === undefined && input.institutionId) {
      const school = await schoolConfig(input.institutionId);
      bound = perCallBound(school.value?.maxReservationUsdPerCall, `${input.provider}:${input.feature}`);
    }
    const amount = bound === undefined ? 0 : toMicros(bound);
    // A call without a positive bound cannot be held under the cap.
    if (amount <= 0) {
      logger.warn('ai_test_spend_unbounded_refused', { feature: input.feature, provider: input.provider });
      throw new AiBudgetError('AI_TEST_SPEND_CAP');
    }
    if (!connected()) throw new Error('database not connected');
    const now = input.now ?? new Date();
    const counter: CounterSpec = { id: `test_spend:${cap.id}`, capMicros: toMicros(cap.capUsd), window: 'test_spend', expiresAt: new Date(now.getTime() + 400 * 86400_000) };
    const environment: CounterSpec = { id: TEST_SPEND_ENVIRONMENT_COUNTER, capMicros: toMicros(cap.capUsd), window: 'test_spend', expiresAt: new Date(now.getTime() + 10 * 365 * 86400_000) };
    await ensureEnvironmentCounter();
    try {
      await BudgetReservation.create({
        _id: key, institutionId: TEST_SPEND_TENANT, userId: input.userId, feature: input.feature, provider: input.provider,
        kind: 'test_spend', amountMicros: amount, counters: [], status: 'reserving', createdAt: now,
        expiresAt: new Date(now.getTime() + (input.ttlMs ?? DEFAULT_RESERVATION_TTL_MS)),
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      // Attempt keys are unique. A reused one is refused rather than run
      // unreserved (its first reservation may be settled), and the first
      // attempt's reservation is never released by this caller.
      logger.warn('ai_test_spend_duplicate_key_refused', { feature: input.feature });
      throw new AiBudgetError('AI_TEST_SPEND_CAP');
    }
    // Environment-wide first (the cap a new spend ID cannot reset), then the
    // window's own counter (reporting); a refusal on either gives back both.
    const onEnvironment = await reserveOn(TEST_SPEND_TENANT, environment, amount);
    const onWindow = onEnvironment && (await reserveOn(TEST_SPEND_TENANT, counter, amount));
    if (!onWindow) {
      if (onEnvironment) await BudgetCounter.updateOne({ _id: environment.id }, { $inc: { committedMicros: -amount } });
      await BudgetReservation.updateOne({ _id: key }, { $set: { status: 'released', amountMicros: 0 } });
      logger.warn('ai_test_spend_cap_refused', { feature: input.feature });
      void recordAlert('ai_test_spend_cap_reached', 'critical', { scope: 'environment', feature: input.feature });
      throw new AiBudgetError('AI_TEST_SPEND_CAP');
    }
    await BudgetReservation.updateOne({ _id: key }, { $set: { status: 'reserved', counters: [environment.id, counter.id] } });
    await checkAlerts(TEST_SPEND_TENANT, [environment, counter]);
    return key;
  } catch (error) {
    if (error instanceof AiBudgetError) throw error;
    storeAlert('ai_test_spend_unavailable', { what: 'test_spend', error: serializeError(error) });
    throw new AiBudgetError('AI_BUDGET_UNAVAILABLE');
  }
}

/** Whether the environment test-spend counter has room for `usd` more (true when no cap is set). Read by the tutor model adapter
 *  before a turn of our own model goes to the paid fallback (llmProvider.setFallbackGate). Fails closed: false when it cannot read. */
export async function testSpendRoom(usd: number): Promise<boolean> {
  const cap = getConfig().aiTestSpend;
  if (!cap) return true;
  try {
    if (!connected()) return false;
    const c = await BudgetCounter.findById(TEST_SPEND_ENVIRONMENT_COUNTER).select('committedMicros').lean();
    return Number(c?.committedMicros ?? 0) + toMicros(usd) <= toMicros(cap.capUsd);
  } catch (error) {
    logger.warn('ai_test_spend_room_unreadable', { error: serializeError(error) });
    return false;
  }
}

/** A turn of our own model that the paid fallback answered (aiGateway.finishAttempt): its cost goes on the test-spend counters after
 *  the fact, as settled spend, with a settled reservation record for reconciliation. The fallback was only used while the counter had
 *  room (testSpendRoom), so the cap is exceeded by one turn at most. Idempotent per attempt key. */
export async function addTestSpend(input: { key: string; feature: string; provider: string; institutionId?: string; userId?: string; usd: number; now?: Date }): Promise<void> {
  if (isDemoSessionInstitution(input.institutionId)) return;
  const cap = getConfig().aiTestSpend;
  if (!cap || !(input.usd >= 0)) return;
  const now = input.now ?? new Date();
  const amount = toMicros(input.usd);
  const counters = [TEST_SPEND_ENVIRONMENT_COUNTER, `test_spend:${cap.id}`];
  try {
    if (!connected()) throw new Error('database not connected');
    await ensureEnvironmentCounter();
    try {
      await BudgetReservation.create({
        _id: testSpendKey(input.key), institutionId: TEST_SPEND_TENANT, userId: input.userId, feature: input.feature, provider: input.provider,
        kind: 'test_spend', amountMicros: amount, actualMicros: amount, counters, status: 'settled', createdAt: now, settledAt: now,
        expiresAt: new Date(now.getTime() + DEFAULT_RESERVATION_TTL_MS),
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) return; // already counted
      throw error;
    }
    const expiresAt = new Date(now.getTime() + 400 * 86400_000);
    for (const id of counters) {
      await BudgetCounter.updateOne(
        { _id: id },
        { $inc: { committedMicros: amount, settledMicros: amount }, $setOnInsert: { institutionId: TEST_SPEND_TENANT, unknownMicros: 0, alerts: [], expiresAt } },
        { upsert: true },
      );
    }
    logger.info('ai_test_spend_fallback_counted', { feature: input.feature, provider: input.provider });
  } catch (error) {
    storeAlert('ai_test_spend_unrecorded', { what: 'test_spend', error: serializeError(error) });
  }
}

export const DEMO_SPEND_TENANT = '__demo_spend__';

// Demo sessions: every bounded call is held on one counter for all demo
// sessions this month (DEMO_LIMITS.monthlyCapUsd). Same reservation records
// as the test cap, so settling and releasing work unchanged. Live-avatar and
// speaking-exam calls are exempt here as from the test cap; demo calls are
// limited by count and length instead.
async function reserveDemoSpend(input: ReserveInput): Promise<string | undefined> {
  if (TEST_SPEND_EXEMPT.has(input.feature)) return undefined;
  const key = testSpendKey(input.key);
  let bound = typeof input.upperBoundUsd === 'number' && Number.isFinite(input.upperBoundUsd) ? input.upperBoundUsd : undefined;
  try {
    if (bound === undefined && input.institutionId) {
      const school = await schoolConfig(input.institutionId);
      bound = perCallBound(school.value?.maxReservationUsdPerCall, `${input.provider}:${input.feature}`);
    }
    const amount = bound === undefined ? 0 : toMicros(bound);
    if (amount <= 0) {
      logger.warn('ai_demo_spend_unbounded_refused', { feature: input.feature, provider: input.provider });
      throw new AiBudgetError('AI_BUDGET_EXCEEDED');
    }
    if (!connected()) throw new Error('database not connected');
    const now = input.now ?? new Date();
    const counter: CounterSpec = { id: `demo_spend:${month(now)}`, capMicros: toMicros(DEMO_LIMITS.monthlyCapUsd), window: 'test_spend', expiresAt: new Date(now.getTime() + 400 * 86400_000) };
    try {
      await BudgetReservation.create({
        _id: key, institutionId: DEMO_SPEND_TENANT, userId: input.userId, feature: input.feature, provider: input.provider,
        kind: 'test_spend', amountMicros: amount, counters: [], status: 'reserving', createdAt: now,
        expiresAt: new Date(now.getTime() + (input.ttlMs ?? DEFAULT_RESERVATION_TTL_MS)),
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      throw new AiBudgetError('AI_BUDGET_EXCEEDED');
    }
    if (!(await reserveOn(DEMO_SPEND_TENANT, counter, amount))) {
      await BudgetReservation.updateOne({ _id: key }, { $set: { status: 'released', amountMicros: 0 } });
      logger.warn('ai_demo_spend_cap_refused', { feature: input.feature });
      void recordAlert('ai_demo_spend_cap_reached', 'warning', { scope: 'demo', feature: input.feature });
      throw new AiBudgetError('AI_BUDGET_EXCEEDED');
    }
    await BudgetReservation.updateOne({ _id: key }, { $set: { status: 'reserved', counters: [counter.id] } });
    return key;
  } catch (error) {
    if (error instanceof AiBudgetError) throw error;
    storeAlert('ai_demo_spend_unavailable', { what: 'demo_spend', error: serializeError(error) });
    throw new AiBudgetError('AI_BUDGET_UNAVAILABLE');
  }
}

// Checks the test-spend cap, pauses and the school budget for one provider
// attempt. Throws an AiBudgetError (before any provider call) when the
// attempt may not run.
export async function reserveAiBudget(input: ReserveInput): Promise<BudgetTicket> {
  const test = await reserveTestSpend(input);
  try {
    const ticket = await reserveSchoolBudget(input);
    return test ? { ...ticket, state: 'reserved', testSpend: true } : ticket;
  } catch (error) {
    if (test) await releaseOne(test);
    throw error;
  }
}

/** AI_UNPAUSED_SCHOOLS (Saudi pack PR 9; lms-test only, deploy/lms-test.flags.json): school codes for which AI runs even while AI is
 *  paused for the site (AI_PAUSED / the global control), each with its own daily cap in USD (`CODE:5`; default 5). The school's own
 *  pause still applies, the test-spend cap stays the hard stop, and every call is metered as usual. Unlisted schools are unchanged. */
export const UNPAUSED_DEFAULT_DAILY_USD = 5;
export function unpausedSchool(institutionId: string | undefined, env: NodeJS.ProcessEnv = process.env): { dailyCapUsd: number } | null {
  if (!institutionId) return null;
  for (const part of String(env.AI_UNPAUSED_SCHOOLS ?? '').split(',')) {
    const [code, cap] = part.trim().split(':');
    if (code && code === institutionId) {
      const n = cap === undefined ? UNPAUSED_DEFAULT_DAILY_USD : Number(cap);
      return { dailyCapUsd: Number.isFinite(n) && n > 0 ? n : UNPAUSED_DEFAULT_DAILY_USD };
    }
  }
  return null;
}

async function reserveSchoolBudget(input: ReserveInput): Promise<BudgetTicket> {
  const grading = GRADING_FEATURES.has(input.feature);
  const none: BudgetTicket = { key: input.key, state: 'unmetered' };
  const inst = input.institutionId;
  const school = inst ? await schoolConfig(inst) : { value: null, available: true };
  const unpaused = unpausedSchool(inst);
  if (!grading) {
    const global = await globalPaused();
    // A listed school runs while the site is paused (its own pause still stops it).
    if ((global.value && !unpaused) || school.value?.aiPaused) {
      logger.warn('ai_paused_refused', { institutionId: inst, feature: input.feature });
      throw new AiBudgetError('AI_PAUSED');
    }
    if (!global.available || !school.available) {
      logger.error('ai_budget_policy_unavailable', { institutionId: inst, feature: input.feature, policy: 'fail_closed', severity: 'critical' });
      throw new AiBudgetError('AI_BUDGET_UNAVAILABLE');
    }
  } else if (inst && !school.available) {
    return recordGradingEmergency(input, inst, input.upperBoundUsd, 'policy_unavailable');
  }
  // A listed school is always held to its daily cap (the lower of that and its own budget's daily cap).
  const own = school.value?.enforcementEnabled ? school.value : null;
  const cfg: BudgetConfig | null = unpaused
    ? { ...(own ?? { aiPaused: false, maxReservationUsdPerCall: school.value?.maxReservationUsdPerCall ?? {} }), enforcementEnabled: true, dailyCapUsd: Math.min(unpaused.dailyCapUsd, own?.dailyCapUsd ?? Infinity) }
    : school.value;
  if (!inst || !cfg?.enforcementEnabled) return none;

  const bound = typeof input.upperBoundUsd === 'number' && Number.isFinite(input.upperBoundUsd) ? input.upperBoundUsd : perCallBound(cfg.maxReservationUsdPerCall, `${input.provider}:${input.feature}`);
  if (bound === undefined) {
    if (!grading) {
      logger.warn('ai_budget_policy_missing', { institutionId: inst, tool: `${input.provider}:${input.feature}` });
      throw new AiBudgetError('AI_BUDGET_POLICY_MISSING');
    }
  }
  const amount = bound === undefined ? 0 : toMicros(bound);
  const now = input.now ?? new Date();
  const counters = standardCounters(inst, cfg, grading ? undefined : input.userId, now);

  try {
    // Idempotent on the attempt key: a replay reserves nothing more.
    try {
      await BudgetReservation.create({
        _id: input.key, institutionId: inst, userId: input.userId, feature: input.feature, provider: input.provider,
        kind: 'standard', amountMicros: amount, counters: [], status: 'reserving', createdAt: now,
        expiresAt: new Date(now.getTime() + (input.ttlMs ?? DEFAULT_RESERVATION_TTL_MS)),
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const existing = await BudgetReservation.findById(input.key).lean();
      if (existing?.status === 'released' && !grading) throw new AiBudgetError('AI_BUDGET_EXCEEDED');
      return { key: input.key, state: 'reserved', kind: existing?.kind };
    }

    const done: CounterSpec[] = [];
    // A grading call without any bound goes straight to the emergency path.
    let ok = bound !== undefined;
    if (ok && amount > 0) {
      for (const c of counters) {
        if (await reserveOn(inst, c, amount)) done.push(c);
        else {
          ok = false;
          break;
        }
      }
      if (!ok) for (const c of done) await BudgetCounter.updateOne({ _id: c.id }, { $inc: { committedMicros: -amount } });
    }
    let kind: IBudgetReservation['kind'] = 'standard';
    let held = ok ? counters : [];
    if (!ok) {
      if (!grading) {
        await BudgetReservation.updateOne({ _id: input.key }, { $set: { status: 'released', amountMicros: 0 } });
        logger.warn('ai_budget_refused', { institutionId: inst, feature: input.feature });
        throw new AiBudgetError('AI_BUDGET_EXCEEDED');
      }
      const allowance: CounterSpec = { id: `${inst}:grading:${month(now)}`, capMicros: toMicros(cfg.gradingAllowanceUsd ?? 0), window: 'grading', expiresAt: new Date(now.getTime() + 400 * 86400_000) };
      if (amount > 0 && (await reserveOn(inst, allowance, amount))) {
        kind = 'grading_allowance';
        held = [allowance];
        logger.warn('ai_budget_grading_allowance_used', { institutionId: inst, feature: input.feature });
      } else {
        // Both exhausted (or no bound): grading still runs, as an observable overrun.
        kind = 'grading_emergency';
        const id = `${inst}:grading_emergency:${month(now)}`;
        await addUncapped(inst, id, amount, new Date(now.getTime() + 400 * 86400_000));
        held = [{ id, capMicros: 0, window: 'grading_emergency', expiresAt: now }];
        logger.error('ai_budget_grading_emergency', { institutionId: inst, feature: input.feature, severity: 'critical' });
        void recordAlert('ai_budget_grading_emergency', 'critical', { scope: 'school_caps_exhausted', feature: input.feature }, inst);
      }
    }
    await BudgetReservation.updateOne({ _id: input.key }, { $set: { status: 'reserved', kind, counters: held.map((c) => c.id) } });
    await checkAlerts(inst, held);
    return { key: input.key, state: 'reserved', kind };
  } catch (error) {
    if (error instanceof AiBudgetError) throw error;
    if (grading) {
      logger.error('ai_budget_store_failed', { institutionId: inst, feature: input.feature, severity: 'critical', policy: 'grading_proceeds', error: serializeError(error) });
      return recordGradingEmergency(input, inst, bound, 'store_failed');
    }
    logger.error('ai_budget_store_failed', { institutionId: inst, feature: input.feature, severity: 'critical', policy: 'fail_closed', error: serializeError(error) });
    throw new AiBudgetError('AI_BUDGET_UNAVAILABLE');
  }
}

// Settles one attempt. A known cost refunds what was not used; an unknown cost
// (null) keeps the whole reservation as unknown exposure. Idempotent.
export async function settleAiBudget(ticket: BudgetTicket, actualUsd: number | null): Promise<void> {
  if (ticket.state !== 'reserved') return;
  await settleOne(ticket.key, actualUsd);
  if (ticket.testSpend) await settleOne(testSpendKey(ticket.key), actualUsd);
}

async function settleOne(key: string, actualUsd: number | null): Promise<void> {
  try {
    const actual = actualUsd === null ? null : toMicros(actualUsd);
    const r = await BudgetReservation.findOneAndUpdate({ _id: key, status: 'reserved' }, { $set: { status: 'settled', actualMicros: actual, settledAt: new Date() } }, { new: false }).lean();
    if (!r) return;
    // One round trip for all counters (P20): the increments are independent.
    const inc = actual === null ? { unknownMicros: r.amountMicros } : { committedMicros: actual - r.amountMicros, settledMicros: actual };
    if (r.counters.length) await BudgetCounter.bulkWrite(r.counters.map((id: string) => ({ updateOne: { filter: { _id: id }, update: { $inc: inc } } })), { ordered: false });
    if (actual === null) {
      logger.info('ai_budget_unknown_cost_retained', { institutionId: r.institutionId, feature: r.feature, provider: r.provider });
      void recordAlert('ai_unknown_cost_reserved', 'warning', { scope: `${r.provider}:${r.feature}`, provider: r.provider, feature: r.feature }, r.institutionId === TEST_SPEND_TENANT ? undefined : r.institutionId);
    }
    if (actual !== null && actual > r.amountMicros) logger.warn('ai_budget_reservation_exceeded', { institutionId: r.institutionId, feature: r.feature });
  } catch (error) {
    // The reservation stays held; the stale sweep keeps it as unknown exposure.
    logger.error('ai_budget_settle_failed', { key, error: serializeError(error) });
  }
}

// Settles every reservation still held under one call, e.g. an avatar
// session's start, its language switches and their test-spend copies
// (keys `<base>`, `<base>:...`). Idempotent.
export async function settleReservationsUnder(base: string, actualUsd: number | null): Promise<number> {
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const held = await BudgetReservation.find({ _id: { $regex: `^${escaped}(:|$)` }, status: 'reserved' }).select('_id').lean();
  for (const r of held) await settleOne(String(r._id), actualUsd);
  return held.length;
}

// The provider was not called: give the reservation back. Idempotent.
export async function releaseAiBudget(ticket: BudgetTicket): Promise<void> {
  if (ticket.state !== 'reserved') return;
  await releaseOne(ticket.key);
  if (ticket.testSpend) await releaseOne(testSpendKey(ticket.key));
}

async function releaseOne(key: string): Promise<void> {
  try {
    const r = await BudgetReservation.findOneAndUpdate({ _id: key, status: 'reserved' }, { $set: { status: 'released', settledAt: new Date() } }, { new: false }).lean();
    if (!r) return;
    if (r.counters.length) await BudgetCounter.bulkWrite(r.counters.map((id: string) => ({ updateOne: { filter: { _id: id }, update: { $inc: { committedMicros: -r.amountMicros } } } })), { ordered: false });
  } catch (error) {
    logger.error('ai_budget_release_failed', { key, error: serializeError(error) });
  }
}

// Reservations left open by a crash or a lost settle. Held ones are kept as
// unknown exposure (the provider may have billed), never refunded; ones that
// crashed mid-reservation are closed without touching counters (any counter
// increments they made stay counted: over-counting, never a bypass).
export async function sweepStaleReservations(opts: { now?: Date; limit?: number } = {}) {
  const now = opts.now ?? new Date();
  const stale = await BudgetReservation.find({ status: { $in: ['reserved', 'reserving'] }, expiresAt: { $lt: now } }).limit(opts.limit ?? 500).lean();
  let expired = 0;
  for (const r of stale) {
    const claimed = await BudgetReservation.updateOne({ _id: r._id, status: r.status }, { $set: { status: 'expired', settledAt: now } });
    if (claimed.modifiedCount !== 1) continue;
    expired += 1;
    if (r.status === 'reserved') for (const id of r.counters) await BudgetCounter.updateOne({ _id: id }, { $inc: { unknownMicros: r.amountMicros } });
  }
  if (expired) logger.warn('ai_budget_stale_reservations_expired', { count: expired });
  return { stale: stale.length, expired };
}

// Validation for enabling enforcement: explicit caps and a reservation ceiling
// for every intended tool without a catalogue price. No defaults are assumed.
export function enforcementProblems(b: {
  dailyCapUsd?: number;
  monthlyCapUsd?: number;
  perUserDailyCapUsd?: number;
  gradingAllowanceUsd?: number;
  intendedTools?: string[];
  maxReservationUsdPerCall?: Record<string, number> | Map<string, number>;
}): string[] {
  const problems: string[] = [];
  for (const f of ['dailyCapUsd', 'monthlyCapUsd', 'perUserDailyCapUsd', 'gradingAllowanceUsd'] as const) {
    if (!(typeof b[f] === 'number' && (b[f] as number) > 0)) problems.push(`${f} is required`);
  }
  if (!b.intendedTools?.length) problems.push('intendedTools is required');
  const bounds = b.maxReservationUsdPerCall instanceof Map ? Object.fromEntries(b.maxReservationUsdPerCall) : b.maxReservationUsdPerCall ?? {};
  for (const tool of b.intendedTools ?? []) {
    if (UNKNOWN_PRICED_TOOLS.includes(tool) && !(bounds[tool] > 0)) problems.push(`maxReservationUsdPerCall.${tool} is required`);
  }
  return problems;
}

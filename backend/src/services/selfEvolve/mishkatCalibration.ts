// Self-evolving loop 1, step 2 (switch mishkatCalib; docs/tutor/SELF_EVOLVING_PLAN.md §1 "Per-school calibration"): Mishkat adjusts to
// each school's teachers without any training. From a school's labels (mishkat_labels) for one criterion, language and question type,
// a monotone table maps Mishkat's raw level to the level that school's teachers give for it (isotonic regression of the teachers'
// mean on Mishkat's level, pool-adjacent-violators), rounded to a level.
//
// A table is used only when it earns it, on the school's own newest decisions: it is fitted on the older 70% of the labels and tested
// on the newest 30%, and becomes active only with CALIB_MIN labels or more and a mean absolute error at least MIN_GAIN points lower
// than Mishkat's raw levels. Each nightly run refits every table from all labels and checks it again.
// Labels left out: changes with reason rubric_unclear (the rubric was the problem, not Mishkat) and criteria Mishkat did not grade.
// Applied at grading time (open.ts, Mishkat7B merge): only Mishkat's own levels move, the raw level is kept on the criterion
// (rawPoints) and the labels keep learning from the raw level.
import { Schema, model, models, type Model } from 'mongoose';
import { MishkatLabel, SelfEvolveRun } from '../../models/SelfEvolve';
import { engineV2 } from '../engineV2';

export const mishkatCalibOn = (): boolean => engineV2('mishkatCalib');
export const CALIB_VERSION = 'iso-v1';
export const CALIB_MIN = 50;
export const MIN_GAIN = 0.05;
export const TEST_SHARE = 0.3;

export interface IMishkatCalibration {
  institutionId: string;
  language: string;
  questionType: string;
  criterionId: string;
  /** map[k] = the level points to use when Mishkat gives k points (k = 0..max). */
  map: number[];
  n: number;
  testN: number;
  maeRaw: number;
  maeCalibrated: number;
  active: boolean;
  computedAt: Date;
  calibVersion: string;
}
const calibSchema = new Schema<IMishkatCalibration>(
  {
    institutionId: { type: String, required: true },
    language: { type: String, required: true },
    questionType: { type: String, required: true },
    criterionId: { type: String, required: true },
    map: { type: [Number], default: [] },
    n: { type: Number, required: true },
    testN: { type: Number, required: true },
    maeRaw: { type: Number, required: true },
    maeCalibrated: { type: Number, required: true },
    active: { type: Boolean, default: false },
    computedAt: { type: Date, required: true },
    calibVersion: { type: String, required: true },
  },
  { collection: 'mishkat_calibrations', versionKey: false },
);
calibSchema.index({ institutionId: 1, language: 1, questionType: 1, criterionId: 1 }, { unique: true });
export const MishkatCalibration: Model<IMishkatCalibration> =
  (models.MishkatCalibration as Model<IMishkatCalibration>) || model<IMishkatCalibration>('MishkatCalibration', calibSchema);

export interface Pair { m: number; t: number }

/** Isotonic (non-decreasing) teacher points by Mishkat points 0..max, rounded to whole levels; unseen levels interpolated. Pure. */
export function fitTable(pairs: Pair[], max: number): number[] {
  const sums = new Array<number>(max + 1).fill(0);
  const cnt = new Array<number>(max + 1).fill(0);
  for (const p of pairs) if (p.m >= 0 && p.m <= max) { sums[p.m] += p.t; cnt[p.m]++; }
  // Pool-adjacent-violators over the levels that have data.
  const blocks: { lo: number; hi: number; sum: number; w: number }[] = [];
  for (let k = 0; k <= max; k++) {
    if (!cnt[k]) continue;
    blocks.push({ lo: k, hi: k, sum: sums[k], w: cnt[k] });
    while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].w > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].w) {
      const b = blocks.pop()!; const a = blocks.pop()!;
      blocks.push({ lo: a.lo, hi: b.hi, sum: a.sum + b.sum, w: a.w + b.w });
    }
  }
  const fitted = new Array<number | null>(max + 1).fill(null);
  for (const b of blocks) for (let k = b.lo; k <= b.hi; k++) if (cnt[k]) fitted[k] = b.sum / b.w;
  // Levels with no data: linear between the nearest fitted levels; beyond them, shifted like the nearest one (the identity's slope).
  const known = fitted.map((v, k) => (v === null ? -1 : k)).filter((k) => k >= 0);
  const out: number[] = [];
  for (let k = 0; k <= max; k++) {
    let v = fitted[k];
    if (v === null) {
      if (!known.length) v = k;
      else {
        const lo = [...known].reverse().find((x) => x < k);
        const hi = known.find((x) => x > k);
        if (lo !== undefined && hi !== undefined) v = fitted[lo]! + ((fitted[hi]! - fitted[lo]!) * (k - lo)) / (hi - lo);
        else if (lo !== undefined) v = fitted[lo]! + (k - lo);
        else v = fitted[hi!]! - (hi! - k);
      }
    }
    out.push(Math.max(0, Math.min(max, Math.round(v))));
  }
  for (let k = 1; k <= max; k++) out[k] = Math.max(out[k], out[k - 1]); // monotone after rounding
  return out;
}

const mae = (pairs: Pair[], f: (m: number) => number) => (pairs.length ? pairs.reduce((s, p) => s + Math.abs(f(p.m) - p.t), 0) / pairs.length : 0);
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Fit on the older part, test on the newest part; the active table is refitted on everything. Pairs in time order. Pure. */
export function evaluateTable(pairs: Pair[], max: number): Omit<IMishkatCalibration, 'institutionId' | 'language' | 'questionType' | 'criterionId' | 'computedAt' | 'calibVersion'> {
  const cut = Math.floor(pairs.length * (1 - TEST_SHARE));
  const train = pairs.slice(0, cut);
  const test = pairs.slice(cut);
  const table = fitTable(train, max);
  const maeRaw = mae(test, (m) => m);
  const maeCalibrated = mae(test, (m) => table[Math.max(0, Math.min(max, m))]);
  const active = pairs.length >= CALIB_MIN && test.length > 0 && maeCalibrated <= maeRaw - MIN_GAIN;
  return { map: active ? fitTable(pairs, max) : table, n: pairs.length, testN: test.length, maeRaw: r3(maeRaw), maeCalibrated: r3(maeCalibrated), active };
}

export interface CalibResult { groups: number; active: number; labels: number; dryRun: boolean; ms: number }

/** The nightly job: refits every (school, language, question type, criterion) table from its labels. */
export async function runMishkatCalibration(opts: { institutionId?: string; dryRun?: boolean; now?: Date } = {}): Promise<CalibResult> {
  const t0 = Date.now();
  const now = opts.now ?? new Date();
  const labels = await MishkatLabel.find({ grader: /^mishkat:/, institutionId: opts.institutionId ?? { $exists: true, $ne: null } })
    .sort({ at: 1 }).select('institutionId language questionType model teacher decision reasonCode at').limit(200_000).lean();
  const groups = new Map<string, { key: Omit<IMishkatCalibration, 'map' | 'n' | 'testN' | 'maeRaw' | 'maeCalibrated' | 'active' | 'computedAt' | 'calibVersion'>; pairs: Pair[]; max: number }>();
  for (const l of labels) {
    if (l.decision === 'changed' && l.reasonCode === 'rubric_unclear') continue;
    for (const mc of l.model) {
      const tc = l.teacher.find((c) => c.criterionId === mc.criterionId);
      // A kept decision stores no teacher levels when the totals decided: the teacher kept Mishkat's level.
      const t = tc ? tc.points : l.decision === 'kept' ? mc.points : null;
      if (t === null || typeof mc.max !== 'number') continue;
      const key = { institutionId: String(l.institutionId), language: l.language ?? 'xx', questionType: l.questionType ?? 'open', criterionId: mc.criterionId };
      const k = JSON.stringify(key);
      const g = groups.get(k) ?? { key, pairs: [], max: mc.max };
      g.pairs.push({ m: Math.round(mc.points), t: Math.round(t) });
      g.max = Math.max(g.max, mc.max);
      groups.set(k, g);
    }
  }
  const rows = [...groups.values()].map((g) => ({ ...g.key, ...evaluateTable(g.pairs, g.max), computedAt: now, calibVersion: CALIB_VERSION }));
  if (!opts.dryRun && rows.length) {
    await MishkatCalibration.bulkWrite(rows.map((r) => ({
      updateOne: { filter: { institutionId: r.institutionId, language: r.language, questionType: r.questionType, criterionId: r.criterionId }, update: { $set: r }, upsert: true },
    })), { ordered: false });
  }
  const out: CalibResult = { groups: rows.length, active: rows.filter((r) => r.active).length, labels: labels.length, dryRun: opts.dryRun === true, ms: Date.now() - t0 };
  if (!opts.dryRun) await SelfEvolveRun.updateOne({ job: 'mishkatCalibration' }, { $set: { lastRunAt: now, lastResult: out } }, { upsert: true });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- applying a table
type Score = { criterionId: string; levelId?: string; points: number; scoredBy?: string; rule?: string; reason?: string };
type Crit = { code: string; points: number; max: number; reasonCode: string; scoredBy?: string; rawPoints?: number; [k: string]: unknown };

/** The nearest level that exists in the rubric (ties: the lower). */
const snap = (points: number, levels: Record<number, string>) => {
  const ks = Object.keys(levels).map(Number).sort((a, b) => a - b);
  if (!ks.length) return { points, levelId: undefined as string | undefined };
  const best = ks.reduce((b, k) => (Math.abs(k - points) < Math.abs(b - points) ? k : b), ks[0]);
  return { points: best, levelId: levels[best] };
};
const reasonFor = (points: number, max: number) => (points >= max ? 'met' : points > 0 ? 'partly_met' : 'not_met');

/** Moves Mishkat's own levels through the school's active tables. Pure; exported for tests. */
export function applyTables<G extends { criterionScores: Score[]; criteria: Crit[]; points: number }>(
  grade: G, tables: Map<string, number[]>, levelsByCriterion: Record<string, Record<number, string>>,
): { grade: G; moved: string[] } {
  const moved: string[] = [];
  const scores = grade.criterionScores.map((s) => {
    const t = s.scoredBy === 'mishkat' ? tables.get(s.criterionId) : undefined;
    if (!t || s.points < 0 || s.points >= t.length) return s;
    const target = snap(t[s.points], levelsByCriterion[s.criterionId] ?? {});
    if (target.points === s.points) return s;
    moved.push(s.criterionId);
    return { ...s, points: target.points, ...(target.levelId ? { levelId: target.levelId } : {}) };
  });
  if (!moved.length) return { grade, moved };
  const criteria = grade.criteria.map((c) => {
    if (!moved.includes(c.code)) return c;
    const s = scores.find((x) => x.criterionId === c.code)!;
    return { ...c, rawPoints: c.points, points: s.points, reasonCode: reasonFor(s.points, c.max) };
  });
  return { grade: { ...grade, criterionScores: scores, criteria, points: scores.reduce((n, s) => n + s.points, 0) }, moved };
}

const cache = new Map<string, { at: number; tables: Map<string, number[]> }>();
/** The school's active tables for one language and question type (cached 10 minutes). */
export async function activeTables(institutionId: string, language: string, questionType: string): Promise<Map<string, number[]>> {
  const k = `${institutionId}|${language}|${questionType}`;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < 600_000) return hit.tables;
  const rows = await MishkatCalibration.find({ institutionId, language, questionType, active: true }).select('criterionId map').lean();
  const tables = new Map(rows.map((r) => [r.criterionId, r.map]));
  cache.set(k, { at: Date.now(), tables });
  return tables;
}

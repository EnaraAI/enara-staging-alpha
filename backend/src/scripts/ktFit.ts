// Knowledge tracing: fit per-skill parameters from the live ledger (docs/specs/knowledge-tracing-fit-plan.md) and, with --write,
// store them in kt_skill_params. Dry run by default: prints counts and parameters only (no learner data). They are used only when
// KT_TUNING.fittedParams is on (off on lms-test). Usage: npx tsx src/scripts/ktFit.ts [--write] [--k 100] [--n-min 300]
import mongoose from 'mongoose';
import { KtLedgerRow, KtSkillParams, LIVE_RUN } from '../models/KtLedger';
import { fitSkill, fitVersion, type FitSequence } from '../services/kt/fit';
import { KT_PARAM_VERSION } from '../services/kt/params';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };

/** Fits every skill with enough evidence. Pure over the rows given (used by the script and its test). */
export async function fitFromLedger(opts: { k: number; nMin: number; write: boolean }) {
  const rows = await KtLedgerRow.find({ kind: 'evidence', replay_run_id: LIVE_RUN, param_version: KT_PARAM_VERSION })
    .select('learner_id skill_id occurred_at score confidence support params.G').sort({ occurred_at: 1 }).lean();
  const bySkill = new Map<string, Map<string, FitSequence>>();
  for (const r of rows) {
    const m = bySkill.get(r.skill_id) ?? new Map<string, FitSequence>();
    m.set(r.learner_id, [...(m.get(r.learner_id) ?? []), { at: new Date(r.occurred_at).getTime(), score: r.score, confidence: r.confidence, support: r.support, guess: r.params.G }]);
    bySkill.set(r.skill_id, m);
  }
  const until = rows.length ? new Date(rows[rows.length - 1].occurred_at) : new Date(0);
  const out: { skill_id: string; n: number; weight: number; L0: number; T: number; S: number; H: number; fit_version: string | null }[] = [];
  for (const [skill, m] of bySkill) {
    const f = fitSkill([...m.values()], { k: opts.k, nMin: opts.nMin });
    const version = f.weight > 0 ? fitVersion(f.params, until) : null;
    out.push({ skill_id: skill, n: f.n, weight: Math.round(f.weight * 1000) / 1000, ...f.params, fit_version: version });
    if (opts.write && version) await KtSkillParams.updateOne({ skill_id: skill }, { $set: { ...f.params, n: f.n, weight: f.weight, fit_version: version } }, { upsert: true });
  }
  return { skills: out.length, fitted: out.filter((x) => x.fit_version).length, rows: rows.length, results: out };
}

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI);
  const r = await fitFromLedger({ k: Number(arg('k', '100')), nMin: Number(arg('n-min', '300')), write: process.argv.includes('--write') });
  console.log(JSON.stringify({ rows: r.rows, skills: r.skills, fitted: r.fitted, written: process.argv.includes('--write') }));
  for (const x of r.results.filter((y) => y.fit_version)) console.log(`${x.skill_id}: n ${x.n}, L0 ${x.L0}, T ${x.T}, S ${x.S}, H ${x.H} (${x.fit_version})`);
  await mongoose.disconnect();
}
if (require.main === module) void main().catch((e) => { console.error(String((e as Error).message)); process.exit(1); });

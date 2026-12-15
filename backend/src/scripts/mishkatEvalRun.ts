// Run 49517163828 (15 Dec 2026, 12:19 PM Cairo): 49/50 scored; this commit only re-reads the bill.
// Mishkat eval run (owner request, 15 Dec 2026): the LIVE Mishkat7B r3 (mishkat-allam on Modal, the service lms-test uses) scores a
// fixed random sample of 50 human-marked Arabic essays it never saw in training (QAES trait scores + the QCAW Arabic essay texts), through
// the LMS's own client and rubric (mishkat7b/client.ts, rubrics/templates.ts language essay, mishkat7b/merge.ts rubricForMishkat7b).
// Run only by .github/workflows/mishkat-eval-run.yml on branch claude/lms-mishkat-eval-run (never merged). The data is downloaded on the
// runner and never committed; the output holds essay ids and Mishkat's levels only, never essay text. One batch: one /warm, one health
// wait, then the essays back to back (at most EVAL_CONCURRENCY in flight), no retries, a hard cap on the scoring time. The service key is
// derived from MAINTENANCE_CI_TOKEN inside the client and never printed. EVAL_DRY=1 only draws and writes the sample.
import fs from 'fs';
import path from 'path';
import { gradeWithMishkat7b, mishkat7bConfig, warmMishkat7b, type Mishkat7bResult } from '../assessment/grading-engine/mishkat7b/client';
import { rubricForMishkat7b } from '../assessment/grading-engine/mishkat7b/merge';
import { rubricFor } from '../assessment/rubrics/templates';

export const SEED = 20261215;
const N = 50;
const BANDS = 5;
const TRAITS = ['organization', 'vocabulary', 'style', 'development', 'mechanics', 'structure', 'relevance'] as const;
const CALL_TIMEOUT_MS = 180_000;
const HEALTH_TIMEOUT_MS = 420_000;
const SCORING_CAP_MS = 15 * 60_000;
// The two QCAW tasks (TOEFL prompts, as given in the QAES paper), in Arabic as the LMS would show them. r3's prompt uses the task text.
export const TASKS: Record<string, string> = {
  '1': 'هل توافق أم لا على العبارة التالية: «جعلت الهواتف ورسائل البريد الإلكتروني التواصل بين الناس أقل طابعًا شخصيًا». اكتب مقالًا تستخدم فيه أسبابًا وأمثلة محددة لدعم رأيك.',
  '2': 'هل توافق أم لا على العبارة التالية: «مكّنت التكنولوجيا طلاب اليوم من تعلّم معلومات أكثر بسرعة». اكتب مقالًا تستخدم فيه أسبابًا وأمثلة محددة لدعم رأيك.',
};

/** RFC 4180 CSV (quoted fields, "" escapes, newlines inside quotes) into rows of objects. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], f = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0] !== '');
  return body.map((r) => Object.fromEntries(head.map((h, k) => [h.trim(), r[k] ?? ''])));
}

/** mulberry32: a small seeded PRNG, so the sample is the same on every machine. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffle<T>(xs: T[], r: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** 50 ids spread over 5 equal-width bands of the holistic score (sum of the 7 final trait scores), 10 per band, shortfall filled at random. */
export function drawSample(scores: Record<string, string>[], seed = SEED): { ids: string[]; bands: { lo: number; hi: number; size: number; drawn: number }[] } {
  const r = rng(seed);
  const hol = scores.map((x) => ({ id: x.essay_id, h: TRAITS.reduce((n, t) => n + Number(x[`${t}_fn`]), 0) })).sort((a, b) => Number(a.id) - Number(b.id));
  const min = Math.min(...hol.map((x) => x.h)), max = Math.max(...hol.map((x) => x.h)), w = (max - min + 1) / BANDS;
  const bandOf = (h: number) => Math.min(BANDS - 1, Math.floor((h - min) / w));
  const per = N / BANDS, picked: string[] = [], bands: { lo: number; hi: number; size: number; drawn: number }[] = [];
  for (let b = 0; b < BANDS; b++) {
    const pool = hol.filter((x) => bandOf(x.h) === b).map((x) => x.id);
    const take = shuffle(pool, r).slice(0, per);
    picked.push(...take);
    bands.push({ lo: Math.ceil(min + b * w), hi: Math.ceil(min + (b + 1) * w) - 1, size: pool.length, drawn: take.length });
  }
  const rest = shuffle(hol.map((x) => x.id).filter((id) => !picked.includes(id)), r);
  picked.push(...rest.slice(0, N - picked.length));
  return { ids: picked.sort((a, b) => Number(a) - Number(b)), bands };
}

async function main() {
  const out = process.env.EVAL_OUT ?? 'mishkat-eval';
  fs.mkdirSync(out, { recursive: true });
  const scores = parseCsv(fs.readFileSync(process.env.EVAL_QAES_CSV ?? 'QAES_trait_scores.csv', 'utf8'));
  const texts = parseCsv(fs.readFileSync(process.env.EVAL_TEXT_CSV ?? 'dataset.csv', 'utf8'));
  const textOf = new Map(texts.map((x) => [x.essay_id, x]));
  // The text file's final scores must equal the official QAES final scores, essay by essay, or the join is wrong: stop.
  let mismatch = 0;
  for (const s of scores) { const t = textOf.get(s.essay_id); if (!t || TRAITS.some((k) => String(Number(t[k])) !== String(Number(s[`${k}_fn`])))) mismatch++; }
  console.log(`data: ${scores.length} scored essays, ${texts.length} texts, ${mismatch} join mismatches`);
  if (mismatch) throw new Error('the texts do not match the official QAES scores');
  const sample = drawSample(scores);
  fs.writeFileSync(path.join(out, 'sample.json'), JSON.stringify({ seed: SEED, n: sample.ids.length, bands: sample.bands, ids: sample.ids }, null, 1));
  console.log(`sample: seed ${SEED}, n ${sample.ids.length}, bands ${JSON.stringify(sample.bands)}`);
  console.log(`ids: ${sample.ids.join(',')}`);
  if (process.env.EVAL_DRY === '1') return;

  const cfg = mishkat7bConfig();
  if (!cfg) throw new Error('Mishkat is not configured (MISHKAT7B_ENDPOINT or MAINTENANCE_CI_TOKEN missing)');
  const tmpl = rubricFor('language', 'essay', 'ar');
  const rubric = rubricForMishkat7b(tmpl!.criteria);
  console.log(`rubric: ${rubric.map((c) => `${c.id}(${c.levels.map((l) => l.points).join('/')})`).join(', ')}`);

  const t0 = Date.now();
  const warmed = await warmMishkat7b();
  let health: { ok?: boolean; version?: string; loadSec?: number } = {};
  try {
    const r = await fetch(`${cfg.base}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    health = r.ok ? await r.json() as typeof health : {};
  } catch { /* reported below */ }
  const healthMs = Date.now() - t0;
  console.log(`warm: ${warmed ? 'answered' : 'no answer (container starting)'}; health after ${(healthMs / 1000).toFixed(1)} s: ${JSON.stringify(health)}`);
  if (!health.ok) throw new Error('Mishkat did not come up: no essay sent');

  const conc = Math.max(1, Math.min(8, Number(process.env.EVAL_CONCURRENCY ?? 4)));
  const results: Record<string, unknown>[] = [];
  const queue = [...sample.ids];
  const s0 = Date.now();
  let skipped = 0;
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      if (Date.now() - s0 > SCORING_CAP_MS) { skipped++; results.push({ id, status: 'skipped_cap' }); continue; }
      const t = textOf.get(id)!;
      const started = Date.now();
      const m: Mishkat7bResult = await gradeWithMishkat7b({ lang: 'ar', type: 'essay', subject: 'arabic', grade_level: 12, question: TASKS[t.essay_set] ?? '', rubric, answer: t.text }, { timeoutMs: CALL_TIMEOUT_MS });
      const ms = Date.now() - started;
      if (m.status === 'ok') {
        results.push({ id, status: 'ok', version: m.version, ms, serverMs: m.serverMs, startedSec: Math.round((started - s0) / 1000), criteria: m.criteria });
        console.log(`essay ${id}: ok ${ms} ms ${m.criteria.map((c) => `${c.id}=${c.level}@${c.confidence}`).join(' ')}`);
      } else {
        results.push({ id, status: 'unavailable', reason: m.reason, ms });
        console.log(`essay ${id}: unavailable (${m.reason}) ${ms} ms`);
      }
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  const scoringMs = Date.now() - s0;
  const ok = results.filter((r) => r.status === 'ok').length;
  const summary = { seed: SEED, n: sample.ids.length, ok, unavailable: results.length - ok - skipped, skipped, concurrency: conc, healthWaitSec: Math.round(healthMs / 1000), modelLoadSec: health.loadSec, version: health.version, scoringSec: Math.round(scoringMs / 1000), startedUtc: new Date(t0).toISOString(), endedUtc: new Date().toISOString() };
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ summary, results: results.sort((a, b) => Number(a.id) - Number(b.id)) }, null, 1));
  console.log(`summary: ${JSON.stringify(summary)}`);
}

if (require.main === module) main().catch((e) => { console.error(`failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });

// Knowledge tracing Phase 1, PR 5: the LMS-agnostic mastery export interface (docs/specs/knowledge-tracing-phase1-plan.md §4).
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  exportMastery, getMasteryAdapter, listMasteryAdapters, MASTERY_EXPORT_BATCH, registerMasteryAdapter, resetMasteryAdaptersForTests,
  validateMasteryRecord, type MasteryExportAdapter, type MasteryExportRecord, type MasteryExportTarget, type MasteryPushResult,
} from '../../src/integrations/lms/core/masteryExport';
import { contractRecord, runMasteryAdapterContract, type AdapterUnderTest } from './masteryExportContract';

// In-memory adapter: what an LMS stores, keyed by (learner, skill). Used to run the contract and the export tests. It is not
// registered anywhere outside tests.
function inMemoryAdapter(kind = 'test_memory') {
  const store = new Map<string, { p: number | null; state: string; exportedAt: string }>();
  let fail = false;
  const adapter: MasteryExportAdapter = {
    kind,
    capabilities: () => ({ skillResults: true, grades: false, reportLink: true }),
    async push(_t, records) {
      if (fail) { fail = false; return records.map(() => ({ ok: false as const, retryable: true, error: 'http_503' })); }
      return records.map((r) => {
        const k = `${r.learnerId}|${r.skillId}`;
        const prev = store.get(k);
        if (!prev || prev.exportedAt <= r.exportedAt) store.set(k, { p: r.pMastery, state: r.state, exportedAt: r.exportedAt });
        return { ok: true as const };
      });
    },
  };
  return { adapter, store, failNext: () => { fail = true; } };
}
const TARGET: MasteryExportTarget = { platformId: 'plat-1', institutionId: 'inst-1', contextId: 'ctx-1' };

runMasteryAdapterContract('in-memory test adapter', async (): Promise<AdapterUnderTest> => {
  const m = inMemoryAdapter();
  return { adapter: m.adapter, target: TARGET, stored: async (l, s) => m.store.get(`${l}|${s}`), failNextPush: m.failNext };
});

afterEach(() => resetMasteryAdaptersForTests());

describe('record validation', () => {
  it('accepts a well-formed record, in Arabic or English subjects alike (ids only)', () => {
    expect(validateMasteryRecord(contractRecord())).toEqual([]);
    expect(validateMasteryRecord(contractRecord({ subjectId: 'arabic', skillId: 'ar.nahw.mubtada', curriculumCodes: [{ framework: 'EG-NC', code: 'AR.8.1.2' }] }))).toEqual([]);
  });
  it('refuses unknown fields, so names, emails or answers can never be exported by mistake', () => {
    expect(validateMasteryRecord({ ...contractRecord(), learnerName: 'x' })).toContain('unknown_field:learnerName');
    expect(validateMasteryRecord({ ...contractRecord(), quote: 'x' })).toContain('unknown_field:quote');
  });
  it('checks every field', () => {
    for (const [over, problem] of [
      [{ pMastery: 1.2 }, 'bad_pMastery'], [{ pMastery: -0.1 }, 'bad_pMastery'], [{ pMastery: Number.NaN }, 'bad_pMastery'],
      [{ state: 'expert' }, 'bad_state'], [{ trend: 'sideways' }, 'bad_trend'], [{ evidenceCount: -1 }, 'bad_evidenceCount'],
      [{ evidenceUrl: 'http://x.test/a' }, 'bad_evidenceUrl'], [{ evidenceUrl: 'javascript:alert(1)' }, 'bad_evidenceUrl'],
      [{ learnerId: 'a b' }, 'bad_learnerId'], [{ curriculumCodes: [{ framework: '', code: 'x' }] }, 'bad_curriculumCodes'],
      [{ lastEvidenceAt: 'yesterday' }, 'bad_lastEvidenceAt'], [{ exportedAt: '' }, 'bad_exportedAt'], [{ paramVersion: 'v 1' }, 'bad_paramVersion'],
    ] as [Partial<MasteryExportRecord>, string][]) expect(validateMasteryRecord(contractRecord(over)), problem).toContain(problem);
    expect(validateMasteryRecord(null)).toEqual(['not_an_object']);
  });
  it('the state and the number agree with the evidence', () => {
    expect(validateMasteryRecord(contractRecord({ evidenceCount: 0, state: 'learning', pMastery: null }))).toContain('state_evidence_mismatch');
    expect(validateMasteryRecord(contractRecord({ evidenceCount: 0, state: 'not_started', pMastery: 0.2 }))).toContain('pMastery_evidence_mismatch');
    expect(validateMasteryRecord(contractRecord({ state: 'not_started' }))).toContain('state_evidence_mismatch');
  });
});

describe('registry', () => {
  it('ships no adapter in Phase 1 (Moodle registers in Phase 2 like any other)', () => {
    expect(listMasteryAdapters()).toEqual([]);
    expect(getMasteryAdapter('lti13')).toBeUndefined();
  });
  it('registers once per kind', () => {
    registerMasteryAdapter(inMemoryAdapter('a').adapter);
    expect(() => registerMasteryAdapter(inMemoryAdapter('a').adapter)).toThrow(/twice/);
    expect(() => registerMasteryAdapter({ ...inMemoryAdapter('').adapter })).toThrow(/kind/);
    expect(listMasteryAdapters().map((a) => a.kind)).toEqual(['a']);
  });
});

describe('exportMastery', () => {
  it('refuses an unknown adapter', async () => {
    await expect(exportMastery('nobody', TARGET, [contractRecord()])).rejects.toThrow(/no mastery adapter/);
  });
  it('sends valid records, never sends invalid ones, and keeps results in input order', async () => {
    const m = inMemoryAdapter();
    registerMasteryAdapter(m.adapter);
    const recs = [contractRecord(), contractRecord({ pMastery: 3 }), contractRecord({ learnerId: 'stu-2' }), contractRecord({ institutionId: 'inst-2' })];
    const s = await exportMastery('test_memory', TARGET, recs);
    expect(s.sent).toBe(2);
    expect(s.invalid.map((x) => x.index)).toEqual([1, 3]);
    expect(s.invalid[1].problems).toEqual(['wrong_institution']);
    expect(s.results.map((r) => (r ? r.ok : null))).toEqual([true, null, true, null]);
    expect(m.store.size).toBe(2);
  });
  it('batches large exports', async () => {
    const sizes: number[] = [];
    registerMasteryAdapter({ kind: 'counting', capabilities: () => ({ skillResults: true, grades: false, reportLink: false }), push: async (_t, r) => { sizes.push(r.length); return r.map(() => ({ ok: true as const })); } });
    const recs = Array.from({ length: MASTERY_EXPORT_BATCH * 2 + 5 }, (_, i) => contractRecord({ learnerId: `stu-${i}` }));
    const s = await exportMastery('counting', TARGET, recs);
    expect(sizes).toEqual([MASTERY_EXPORT_BATCH, MASTERY_EXPORT_BATCH, 5]);
    expect(s.sent).toBe(recs.length);
  });
  it('an adapter that throws or miscounts results never counts as sent', async () => {
    registerMasteryAdapter({ kind: 'throws', capabilities: () => ({ skillResults: true, grades: false, reportLink: false }), push: async () => { throw new Error('boom'); } });
    registerMasteryAdapter({ kind: 'short', capabilities: () => ({ skillResults: true, grades: false, reportLink: false }), push: async () => [{ ok: true } as MasteryPushResult] });
    for (const kind of ['throws', 'short']) {
      const s = await exportMastery(kind, TARGET, [contractRecord(), contractRecord({ learnerId: 'stu-2' })]);
      expect(s).toMatchObject({ sent: 0, failed: 2, retryable: 2 });
      expect(s.results.every((r) => r && !r.ok && r.error === 'adapter_error')).toBe(true);
    }
  });
  it('gives the adapter frozen copies, so it cannot change the caller\'s records', async () => {
    let frozen = false;
    registerMasteryAdapter({ kind: 'peek', capabilities: () => ({ skillResults: true, grades: false, reportLink: false }), push: async (_t, r) => { frozen = Object.isFrozen(r[0]); return r.map(() => ({ ok: true as const })); } });
    await exportMastery('peek', TARGET, [contractRecord()]);
    expect(frozen).toBe(true);
  });
  it('counts retryable failures from the platform', async () => {
    const m = inMemoryAdapter();
    registerMasteryAdapter(m.adapter);
    m.failNext();
    const s = await exportMastery('test_memory', TARGET, [contractRecord()]);
    expect(s).toMatchObject({ sent: 0, failed: 1, retryable: 1 });
  });
});

describe('agnostic by construction', () => {
  const src = path.join(__dirname, '../../src');
  const read = (p: string) => fs.readFileSync(path.join(src, p), 'utf8');
  it('the export interface names no vendor and touches no database', () => {
    const code = read('integrations/lms/core/masteryExport.ts').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/**')).join('\n');
    expect(code).not.toMatch(/moodle|canvas|blackboard|classroom|schoology|brightspace|d2l/i);
    expect(code).not.toMatch(/from ['"](mongoose|\.\.\/\.\.\/\.\.\/models)/);
  });
  it('the mastery engine (services/kt, when it exists) never imports from integrations/', () => {
    const dir = path.join(src, 'services/kt');
    if (!fs.existsSync(dir)) return;
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []));
    for (const f of walk(dir)) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/from ['"][^'"]*integrations\//);
  });
});

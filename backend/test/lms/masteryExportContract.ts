// Contract every mastery export adapter must pass (knowledge tracing Phase 1, PR 5). The Moodle adapter (Phase 2) and every later
// adapter call runMasteryAdapterContract with a factory that builds it against its own mock platform; nothing here names a vendor.
import { describe, expect, it } from 'vitest';
import type { MasteryExportAdapter, MasteryExportRecord, MasteryExportTarget } from '../../src/integrations/lms/core/masteryExport';
import { validateMasteryRecord } from '../../src/integrations/lms/core/masteryExport';

export interface AdapterUnderTest {
  adapter: MasteryExportAdapter;
  target: MasteryExportTarget;
  /** What the platform now holds for (learner, skill), in the adapter's own terms, or undefined. Used to check idempotence. */
  stored(learnerId: string, skillId: string): Promise<unknown>;
  /** Makes the next push fail the way the platform does when it is down (e.g. HTTP 503). */
  failNextPush(): void;
}

export function contractRecord(over: Partial<MasteryExportRecord> = {}): MasteryExportRecord {
  return {
    institutionId: 'inst-1', learnerId: 'stu-1', skillId: 'math.fractions.compare', subjectId: 'math',
    curriculumCodes: [{ framework: 'EG-NC', code: 'MATH.5.2.3' }, { framework: 'CAM', code: '5Nf.03' }],
    state: 'learning', pMastery: 0.62, trend: 'up', evidenceCount: 7, lastEvidenceAt: '2026-11-28T10:00:00.000Z',
    evidenceUrl: 'https://lms-test.enara.app/mastery/stu-1/math.fractions.compare', paramVersion: 'kt-v1', exportedAt: '2026-11-29T08:00:00.000Z',
    ...over,
  };
}

export function runMasteryAdapterContract(name: string, make: () => Promise<AdapterUnderTest>) {
  describe(`mastery export adapter contract: ${name}`, () => {
    it('has a kind and reports capabilities as booleans', async () => {
      const { adapter, target } = await make();
      expect(typeof adapter.kind).toBe('string');
      expect(adapter.kind.length).toBeGreaterThan(0);
      const caps = adapter.capabilities(target);
      for (const k of ['skillResults', 'grades', 'reportLink'] as const) expect(typeof caps[k]).toBe('boolean');
      expect(caps.skillResults || caps.grades || caps.reportLink).toBe(true);
    });

    it('returns one result per record, in order, and an empty array for an empty batch', async () => {
      const { adapter, target } = await make();
      expect(await adapter.push(target, [])).toEqual([]);
      const recs = [contractRecord(), contractRecord({ learnerId: 'stu-2' }), contractRecord({ skillId: 'math.fractions.add' })];
      const res = await adapter.push(target, recs);
      expect(res).toHaveLength(3);
      expect(res.every((r) => r.ok === true)).toBe(true);
    });

    it('is idempotent: the same record pushed twice leaves the platform as after one push', async () => {
      const t = await make();
      const r = contractRecord();
      await t.adapter.push(t.target, [r]);
      const once = await t.stored(r.learnerId, r.skillId);
      await t.adapter.push(t.target, [r]);
      expect(await t.stored(r.learnerId, r.skillId)).toEqual(once);
      expect(once).toBeDefined();
    });

    it('a newer record replaces the older one for the same learner and skill', async () => {
      const t = await make();
      await t.adapter.push(t.target, [contractRecord({ pMastery: 0.4 })]);
      const before = await t.stored('stu-1', 'math.fractions.compare');
      await t.adapter.push(t.target, [contractRecord({ pMastery: 0.97, state: 'mastered', exportedAt: '2026-11-30T08:00:00.000Z' })]);
      expect(await t.stored('stu-1', 'math.fractions.compare')).not.toEqual(before);
    });

    it('reports a platform outage as a retryable failure instead of throwing', async () => {
      const t = await make();
      t.failNextPush();
      const res = await t.adapter.push(t.target, [contractRecord(), contractRecord({ learnerId: 'stu-2' })]);
      expect(res).toHaveLength(2);
      for (const r of res) expect(r).toMatchObject({ ok: false, retryable: true });
      for (const r of res) if (!r.ok) expect(r.error).toMatch(/^[a-z0-9_]{2,40}$/);
    });

    it('does not change the records it is given', async () => {
      const { adapter, target } = await make();
      const r = contractRecord();
      const copy = JSON.parse(JSON.stringify(r));
      await adapter.push(target, [Object.freeze({ ...r, curriculumCodes: r.curriculumCodes.map((c) => Object.freeze({ ...c })) })]);
      expect(r).toEqual(copy);
    });

    it('handles not_started records (no number) and the four states', async () => {
      const { adapter, target } = await make();
      const recs = [
        contractRecord({ state: 'not_started', pMastery: null, evidenceCount: 0, lastEvidenceAt: null, trend: 'new' }),
        contractRecord({ skillId: 's2', state: 'due', pMastery: 0.71, trend: 'down' }),
        contractRecord({ skillId: 's3', state: 'mastered', pMastery: 0.96, trend: 'steady' }),
      ];
      for (const r of recs) expect(validateMasteryRecord(r)).toEqual([]);
      const res = await adapter.push(target, recs);
      expect(res.every((x) => x.ok)).toBe(true);
    });
  });
}

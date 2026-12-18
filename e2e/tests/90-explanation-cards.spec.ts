import { test, expect } from '@playwright/test';
import { enaraApi, login, maintenance } from '../lib/enara';

// Scenario 90 (owner go, 18 Dec 2026; docs/tutor/SELF_EVOLVING_PLAN.md §3, switches explainCards / explainReuse): the explanations library.
//   - Teachers' card list answers for their school (no card yet on a fresh stack); an unknown card cannot be stopped or started.
//   - Owner's word (18 Dec 2026): no teacher approval; a card is published once it passes the AI review and worked for enough
//     learners, and a teacher can stop it for their school at any time.
//   - Writing cards calls a model, so without a cost cap the maintenance route is a dry run (candidates and an estimate), and a cap
//     above $5 is refused.
//   - The nightly job credits explanation offers (none yet) and the report counts cards.
test.describe.serial('90 · explanation cards: teacher list, stop guard, dry run without a cap', () => {
  test('a teacher\'s card list answers for their school; an unknown card is 404', async () => {
    const admin = await login('admin.a');
    const r = await enaraApi.get('/api/self-evolve/cards', admin);
    expect(Array.isArray(r.cards)).toBe(true);
    for (const c of r.cards) expect(['published', 'suggested']).toContain(c.status);
    for (const action of ['stop', 'start', 'approve']) {
      await expect(enaraApi.post(`/api/self-evolve/cards/ec_00000000-0000-0000-0000-000000000000/${action}`, admin, {})).rejects.toThrow(/404/);
    }
    await expect(enaraApi.post('/api/self-evolve/cards/not-a-card/approve', admin, {})).rejects.toThrow(/404/);
  });

  test('writing cards: a dry run without a cost cap; a cap over $5 is refused', async () => {
    const r = await maintenance('POST', '/self-evolve/explain-cards', {});
    expect(r).toMatchObject({ dryRun: true, made: 0, published: 0, failedJudge: 0, stoppedAtCap: false });
    expect(Array.isArray(r.candidates)).toBe(true);
    await expect(maintenance('POST', '/self-evolve/explain-cards', { capUsd: 50 })).rejects.toThrow(/400/);
  });

  test('the nightly job settles explanation offers; the report counts cards', async () => {
    const run = await maintenance('POST', '/self-evolve/run', { institutionId: 'LT-SCHOOL-A', jobs: ['explainEvents'] });
    expect(run.explainEvents).toMatchObject({ dryRun: false });
    expect(run.explainSettle).toMatchObject({ retired: 0, published: 0 });
    const rep = await maintenance('GET', '/self-evolve/report');
    expect(rep.explainCards).toMatchObject({ cards: expect.any(Number), published: expect.any(Number), approved: expect.any(Number), stopped: expect.any(Number) });
  });
});

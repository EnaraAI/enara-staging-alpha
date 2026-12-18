import { describe, expect, it } from 'vitest';
import { TUTOR_OPS_PATHS, tutorOpsRouter } from '../src/maintenance/tutorOps';

describe('tutorOps router', () => {
  it('serves exactly the paths stagingSeed lets through', () => {
    const paths = (tutorOpsRouter.stack as { route?: { path: string } }[]).map((l) => l.route?.path).filter(Boolean).sort();
    expect(paths).toEqual([...TUTOR_OPS_PATHS].sort());
  });
});

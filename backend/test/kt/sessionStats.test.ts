import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDb, stopDb } from './helpers';

// Knowledge tracing gate 2 step 0: the read-only shape of real tutor sessions (medians and counts only).
describe('tutorSessionStats', () => {
  beforeAll(async () => { await startDb('sessionstats'); });
  afterAll(async () => { await stopDb(); });
  it('medians over live students only; sessions need a learner message; counts only, no ids', async () => {
    const { Student } = await import('../../src/models/Student');
    const { TutorMessage } = await import('../../src/models/TutorMessage');
    await Student.collection.insertMany([{ id: 's1', origin: 'live' }, { id: 's2' }, { id: 'demo', origin: 'demo_seed' }]);
    const now = Date.now();
    const msg = (sessionId: string, studentId: string, role: 'ai' | 'user', minutesAgo: number, n: number) => ({ id: `${sessionId}-${n}`, sessionId, studentId, role, content: 'x', timestamp: new Date(now - minutesAgo * 60_000) });
    const docs = [];
    // s1: three sessions (2 days apart) with 4, 6 and 8 tutor turns; s2: one session with 10; demo: ignored; a session with no learner message: ignored.
    for (const [sid, st, turns, daysAgo] of [['a', 's1', 4, 4], ['b', 's1', 6, 2], ['c', 's1', 8, 0], ['d', 's2', 10, 1], ['e', 'demo', 50, 1]] as const) {
      for (let i = 0; i < turns; i += 1) { docs.push(msg(sid, st, 'user', daysAgo * 1440 + 30 - i * 2, i * 2)); docs.push(msg(sid, st, 'ai', daysAgo * 1440 + 29 - i * 2, i * 2 + 1)); }
    }
    docs.push(msg('f', 's2', 'ai', 10, 0));
    await TutorMessage.collection.insertMany(docs);
    const { tutorSessionStats } = await import('../../src/services/kt/sessionStats');
    const s = await tutorSessionStats({ days: 90 });
    expect(s).toMatchObject({ sessions: 4, learners: 2, learnersWithTwoOrMoreSessions: 1, medianTutorTurnsPerSession: 7, medianDaysBetweenSessions: 2, enoughData: false });
    expect(JSON.stringify(s)).not.toMatch(/s1|s2|demo/);
  });
});

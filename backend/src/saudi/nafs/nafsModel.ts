import { getConfig } from '../../config/env';
import { askForJson } from '../../services/aiJson';

// The model for the NAFS generator and its judge (Saudi pack PR 15): the metered AI gateway (askForJson). In the E2E stack only, a
// deterministic stand-in replaces it so the flow (draft -> judge -> retry -> flag -> teacher) can be tested without a model: it needs
// LMS_E2E_MOCK_AI=true AND a local test database (a *.local host), so it can never run on lms-test (the deploy also refuses any switch
// whose name contains MOCK). The stand-in calls nothing and records nothing in the usage ledger.
type Ask = typeof askForJson;

export function mockAiOn(env: NodeJS.ProcessEnv = process.env, mongoUri = getConfig().mongoUri): boolean {
  return env.LMS_E2E_MOCK_AI === 'true' && /^mongodb:\/\/([^@/]*@)?[a-z0-9.-]+\.local(:\d+)?\//i.test(mongoUri ?? '');
}

export const FAIL_MARK = 'بديلان صحيحان';
let seq = 0;

/** The E2E stand-in. Drafts: n plain items on the outcome; when n >= 2 (or on a retry) the last one carries FAIL_MARK. Judge: an item
 *  with FAIL_MARK has two correct options; any other gets full marks. */
const mockAsk = (async (p: { feature: string; user: string; validate: (v: unknown) => unknown }) => {
  if (p.feature === 'sa_nafs_judge') {
    const bad = p.user.includes(FAIL_MARK);
    return { model: 'e2e-mock', value: p.validate(bad ? { answer: 0, correctCount: 2, outcome: 3, rubric: 3, reasons: ['في السؤال بديلان صحيحان (نموذج تجريبي للاختبار الآلي)'] } : { answer: 0, correctCount: 1, outcome: 5, rubric: 4, reasons: [] }) };
  }
  const n = Number(/عدد الأسئلة: (\d+)/.exec(p.user)?.[1] ?? 1);
  const retry = p.user.includes('ملاحظات المحكّم');
  const items = Array.from({ length: n }, (_, k) => {
    seq += 1;
    const a = 3 + ((seq * 7) % 9); const b = 2 + (seq % 5);
    const bad = retry || (n >= 2 && k === n - 1);
    return bad
      ? { stem: `إذا كانت س = ${a}، فما قيمة العبارة ${b}س؟ (${FAIL_MARK})`, options: [String(a * b), String(a * b + 1), String(a + b), String(a * b - 1)], answerIndex: 0 }
      : { stem: `إذا كانت س = ${a}، فما قيمة العبارة ${b}س + ${b}؟`, options: [String(a * b + b), String(a * b + b + 1), String(a * b + b - 1), String(a * b + b + 2)], answerIndex: 0 };
  });
  return { model: 'e2e-mock', value: p.validate({ items }) };
}) as unknown as Ask;

export const askModel: Ask = ((params: Parameters<Ask>[0]) => (mockAiOn() ? mockAsk(params) : askForJson(params))) as Ask;

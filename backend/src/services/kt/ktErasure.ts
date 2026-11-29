// PDPL permanent deletion for knowledge tracing (plan §1 "PDPL"), called only from services/studentErasure.ts.
// kt_ledger rows are anonymised like the grade ledger: they move to one random anonymous id, and the learner's quotes are dropped.
// kt_mastery_state rows are deleted. This is the ONLY place that writes kt_ledger through the raw collection (a test greps for it).
import { randomUUID } from 'crypto';
import { KtLearnerProfile, KtLedgerRow, KtMasteryState } from '../../models/KtLedger';

export async function anonymiseKtLedger(studentId: string): Promise<{ anonymised: Record<string, number>; removed: Record<string, number> }> {
  const anonymousId = `anon-kt-${randomUUID()}`;
  const res = await KtLedgerRow.collection.updateMany({ learner_id: studentId }, { $set: { learner_id: anonymousId, quote: null, note: null, anonymised: true } });
  const removed = (await KtMasteryState.deleteMany({ learner_id: studentId })).deletedCount;
  await KtLearnerProfile.deleteMany({ learner_id: studentId });
  // Counted only when there are any (the erasure answer is unchanged otherwise).
  return { anonymised: res.modifiedCount ? { kt_ledger: res.modifiedCount } : {}, removed: removed ? { kt_mastery_state: removed } : {} };
}

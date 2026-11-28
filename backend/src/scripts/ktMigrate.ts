// Knowledge tracing Phase 1 schema, by hand: `npm run kt:migrate -- --dry-run` prints what would change; without --dry-run it applies
// it (the same function the migration 2026-12-11-kt-phase1-schema runs on deploy). Counts and ids only.
import mongoose from 'mongoose';
import { ktPhase1Schema } from '../migrations/ktPhase1';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri);
  const report = await ktPhase1Schema({ dryRun: process.argv.includes('--dry-run') });
  console.log(JSON.stringify(report, null, 2));
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(String((e as Error).message));
  process.exit(1);
});

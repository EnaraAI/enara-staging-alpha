// Knowledge tracing backfill by hand: `npm run kt:backfill -- --dry-run [--school <id>]` prints counts and the tagging coverage;
// without --dry-run it applies every page. Counts and ids only.
import mongoose from 'mongoose';
import { ktBackfill } from '../services/kt/backfill';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri);
  const dryRun = process.argv.includes('--dry-run');
  const i = process.argv.indexOf('--school');
  const institutionId = i > 0 ? process.argv[i + 1] : undefined;
  let after: string | undefined;
  const pages = [];
  do {
    const r = await ktBackfill({ dryRun, institutionId, after, report: !after });
    pages.push(r);
    after = r.nextAfter ?? undefined;
  } while (after);
  console.log(JSON.stringify(pages, null, 2));
  await mongoose.disconnect();
}

main().catch((e) => {
  console.error(String((e as Error).message));
  process.exit(1);
});

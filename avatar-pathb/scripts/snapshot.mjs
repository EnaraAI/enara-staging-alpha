#!/usr/bin/env node
/**
 * Makes the tier-C images: a static PNG of each teacher (transparent
 * background) rendered by the real app in headless Chromium.
 *
 *   npm run snapshot            → public/avatars/teacher_m.png, teacher_f.png
 *
 * It uses public/avatars/teacher_<id>.glb when it exists (after
 * `npm run convert`), otherwise the placeholder teacher, so tier C works from
 * day one. Needs Playwright with Chromium (`npx playwright install chromium`
 * if it is not installed globally).
 */
import { createServer } from 'vite';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    const g = execSync('npm root -g').toString().trim();
    return require(path.join(g, 'playwright'));
  }
}

const ids = process.argv.slice(2).filter((a) => a === 'm' || a === 'f');
const teachers = ids.length ? ids : ['m', 'f'];

const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const url = server.resolvedUrls.local[0];
const { chromium } = loadPlaywright();
const browser = await chromium.launch();
try {
  for (const id of teachers) {
    const page = await browser.newPage({ viewport: { width: 520, height: 1040 }, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error(`[${id}] page error:`, e.message));
    await page.goto(`${url}?snapshot=${id}`);
    await page.waitForFunction(() => window.__snapshotReady === true, null, { timeout: 60000 });
    await page.waitForTimeout(300);
    const out = path.join(root, 'public', 'avatars', `teacher_${id}.png`);
    await page.locator('#gl').screenshot({ path: out, omitBackground: true });
    console.log('wrote', path.relative(root, out));
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}

#!/usr/bin/env node
/**
 * Records the demo as a smooth 30 fps video, whatever the machine's real fps.
 *
 *   node scripts/record-demo.mjs [m|f] [--out file.mp4] [--max-s 45]
 *
 * Loads the app in capture mode (`?capture=1&tier=A`): the real-time loop is
 * off and every frame is stepped with window.__advance(1000/30), so 30 video
 * frames = exactly 1 s of lesson time. Frames are screenshotted at 1280×720
 * (board, teacher, captions and the event log) and encoded with ffmpeg
 * (libx264, yuv420p, crf 23). Recording stops ~1.5 s after the demo ends.
 */
import { createServer } from 'vite';
import { createRequire } from 'node:module';
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { chromium } = (() => {
  try { return require('playwright'); } catch { return require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
})();
const argv = process.argv.slice(2);
const id = argv.find((a) => a === 'm' || a === 'f') ?? 'm';
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const out = path.resolve(opt('--out', path.join(root, 'e2e', 'out', `demo-${id}.mp4`)));
const maxS = Number(opt('--max-s', 45));
const FPS = 30;
const ffmpeg = fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : 'ffmpeg';

const frames = fs.mkdtempSync(path.join(os.tmpdir(), `pathb-frames-${id}-`));
const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
let n = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`${server.resolvedUrls.local[0]}?capture=1&tier=A&teacher=${id}`);
  await page.waitForFunction(() => window.__pathb?.ready === true && typeof window.__advance === 'function', null, { timeout: 60000 });
  for (let i = 0; i < 10; i++) await page.evaluate(() => window.__advance(1000 / 30)); // settle the pose
  await page.evaluate(() => { window.__pathb.playDemo(); });
  let doneAt = -1;
  const t0 = Date.now();
  for (; n < maxS * FPS; n++) {
    await page.evaluate((ms) => window.__advance(ms), 1000 / FPS);
    await page.screenshot({ path: path.join(frames, `f${String(n).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 92 });
    if (doneAt < 0 && (await page.evaluate(() => window.__pathb.demoDone))) doneAt = n;
    if (doneAt >= 0 && n - doneAt >= FPS * 1.5) break;
    if (n % 150 === 0) console.log(`  frame ${n} (${(n / FPS).toFixed(1)} s of lesson, ${((Date.now() - t0) / 1000).toFixed(0)} s wall)`);
  }
  console.log(`captured ${n + 1} frames = ${((n + 1) / FPS).toFixed(1)} s; demo finished at ${doneAt >= 0 ? (doneAt / FPS).toFixed(1) + ' s' : 'not within the limit'}`);
} finally {
  await browser.close();
  await server.close();
}
fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(frames, 'f%05d.jpg'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23', '-movflags', '+faststart', out], { stdio: 'inherit' });
fs.rmSync(frames, { recursive: true, force: true });
console.log('wrote', out);

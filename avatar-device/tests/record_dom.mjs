// Records the RIGHT side as the browser composites it (DOM mode: <video> + face overlay canvas), via Playwright's
// own page video, with a sync flash at the timeline's zero.
import { chromium } from 'playwright';
import fs from 'fs';
const dir = process.argv[2];
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ viewport: { width: 792, height: 740 }, recordVideo: { dir, size: { width: 792, height: 740 } } });
const p = await ctx.newPage();
p.on('pageerror', e => console.log('pageerror', e.message));
await p.goto('http://127.0.0.1:8765/index.html?mode=dom');
await p.addStyleTag({ content: '#info{display:none} body{overflow:hidden}' });
await p.waitForFunction(() => document.getElementById('info').textContent === 'ready' || window.loadError, null, { timeout: 30000 });
await p.waitForTimeout(1500);
const r = await p.evaluate(() => window.runTimeline({ marker: true, secs: 30.5 }));
const g = r.gaps.slice(3);
console.log(JSON.stringify({ renders: r.renders, fps: r.renders / r.wall, max_gap: Math.max(...g), log: r.log.map(x => x.start_s) }));
await p.close();
const v = await p.video().path();
await ctx.close(); await b.close();
console.log('VIDEO ' + v);

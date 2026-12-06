// Device test: the real page under emulated devices. Per profile: delivered frames vs expected (25 fps), stalls,
// main-thread CPU busy %, bytes downloaded (one-time teacher pack, and during the lesson), load time on its network.
import { chromium } from 'playwright';
const PACK = process.argv[2] || 'pack/';
const PROFILES = [
  { name: 'cheap Android phone', cpu: 6, vw: 360, vh: 780, dpr: 2, mobile: true, net: { down: 1.6e6 / 8, up: 750e3 / 8, lat: 150 } },
  { name: 'mid-range Android phone', cpu: 4, vw: 393, vh: 851, dpr: 2.75, mobile: true, net: { down: 9e6 / 8, up: 3e6 / 8, lat: 60 } },
  { name: 'mid phone', cpu: 2, vw: 390, vh: 844, dpr: 3, mobile: true, net: { down: 20e6 / 8, up: 5e6 / 8, lat: 40 } },
  { name: 'low-end laptop', cpu: 4, vw: 1366, vh: 768, dpr: 1, mobile: false, net: { down: 10e6 / 8, up: 2e6 / 8, lat: 40 } },
];
const only = process.argv[3];
const out = [];
for (const P of PROFILES.filter((p) => !only || p.name.includes(only))) {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ viewport: { width: P.vw, height: P.vh }, deviceScaleFactor: P.dpr, isMobile: P.mobile, hasTouch: P.mobile });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, downloadThroughput: P.net.down, uploadThroughput: P.net.up, latency: P.net.lat });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: P.cpu });
  await cdp.send('Performance.enable');
  let bytes = 0, phase = 'load';
  const byPhase = { load: 0, lesson: 0 }, files = {};
  const urls = {};
  cdp.on('Network.responseReceived', (e) => { urls[e.requestId] = e.response.url; });
  cdp.on('Network.loadingFinished', (e) => {
    byPhase[phase] += e.encodedDataLength;
    const u = (urls[e.requestId] || '').replace(/^.*8765\//, '');
    files[u] = e.encodedDataLength;
  });
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:8765/index.html?pack=${PACK}`);
  await page.waitForFunction(() => document.getElementById('info').textContent === 'ready' || window.loadError, null, { timeout: 180000 });
  const loadS = (Date.now() - t0) / 1000;
  const err = await page.evaluate(() => window.loadError || null);
  await page.waitForTimeout(1000);
  phase = 'lesson';
  const m0 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const r = await page.evaluate(() => window.runTimeline({ secs: 30 }));
  const m1 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const g = r.gaps.slice(3);
  const expected = Math.round(25 * r.wall);
  const res = {
    profile: P.name, cpu_throttle: P.cpu, viewport: `${P.vw}x${P.vh}@${P.dpr}`,
    fps: +(r.renders / r.wall).toFixed(1), frames_delivered: r.renders, frames_expected: expected,
    delivered_pct: +(100 * r.renders / expected).toFixed(1),
    stalls_over_100ms: g.filter((x) => x > 100).length, stalls_over_200ms: g.filter((x) => x > 200).length,
    max_gap_ms: Math.round(Math.max(...g)), p99_gap_ms: Math.round(g.sort((a, b) => a - b)[Math.floor(g.length * 0.99)]),
    main_thread_busy_pct: +(100 * (m1.TaskDuration - m0.TaskDuration) / r.wall).toFixed(1),
    script_pct: +(100 * (m1.ScriptDuration - m0.ScriptDuration) / r.wall).toFixed(1),
    js_heap_mb: +(m1.JSHeapUsedSize / 1e6).toFixed(1),
    mouth_prep_ms_max: Math.max(...r.log.map((x) => x.prep_ms)),
    load_s: loadS, download_load_bytes: byPhase.load, download_during_lesson_bytes: byPhase.lesson,
    error: err,
  };
  res.files = files;
  out.push(res);
  console.log(JSON.stringify(res));
  await b.close();
}
console.log('ALL ' + JSON.stringify(out));

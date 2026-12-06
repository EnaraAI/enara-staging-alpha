// still check: the real page draws clip frame fi with mouth k; screenshot the video box (compare with sim.py)
import { chromium } from "playwright";
const [pack, clip, fis, k, outp] = process.argv.slice(2);
const b = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const pg = await b.newPage({ viewport: { width: 1280, height: 800 } });
await pg.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { return g.call(this, t, Object.assign({}, o, { preserveDrawingBuffer: true })); }; });
await pg.goto(`http://127.0.0.1:8765/index.html?pack=${pack}`);
await pg.waitForFunction(() => document.getElementById('info').textContent === 'ready' || window.loadError, null, { timeout: 30000 });
await pg.waitForTimeout(1000);
for (const fi of fis.split(",").map(Number)) {
  await pg.evaluate(async ([clip, fi, k]) => {
    const av = window.av;
    for (const v of Object.values(av.v)) v.pause();
    av._faceState = function () { this.mouthTop = [[1, k]]; this.mouthA = 1; this.exprW = [0, 0, 0, 0, 0]; };
    av.prev = null; av.cur = clip; av.xf = 1; av._layers();
    const v = av.v[clip];
    await new Promise((r) => { v.onseeked = r; v.currentTime = fi / 25 + 0.004; });
    await new Promise((r) => setTimeout(r, 400));
    v._mt = fi / 25; av._draw();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }, [clip, fi, +k]);
  const r = await pg.evaluate((clip) => { const e = window.av.v[clip].getBoundingClientRect(); return [e.x, e.y, e.width, e.height]; }, clip);
  await pg.screenshot({ path: `${outp}_${fi}.png`, clip: { x: r[0], y: r[1], width: r[2], height: r[3] } });
}
await b.close();

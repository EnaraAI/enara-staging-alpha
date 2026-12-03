// Board items for the self-drawing whiteboard, built with the live tutor's own visual code (avatar visuals guidelines):
// vendor/visualSpec.ts (renderVisualSpec + STYLE), vendor/mathVisuals.ts (number line, fractions, shapes drawn by code),
// vendor/visualCheck.ts (fixSvgLayout, svgProblems), isolateEquations from avatarVisuals.ts (vendor/isolate.ts).
// Copied from origin/lms-test-live 01257c3c3 (read only); see vendor/SOURCE.
//
//   node --experimental-strip-types boardgen/make_board.mjs board_script.json OUT_DIR
//
// Each item is rendered in Chrome on a transparent background (the whiteboard is the white background) and split into
// parts (title, each line or step, each svg shape, each svg label). Out: one PNG per part + board_spec.json for
// asm/board.py ("parts" elements: each part revealed in order: text wipes in its reading direction, lines/curves wipe
// along their long side, labels and dots fade).
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderVisualSpec } from './vendor/visualSpec.ts';
import { fixSvgLayout, svgProblems } from './vendor/visualCheck.ts';
import { isolateEquations } from './vendor/isolate.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const sanitize = (s) => s; // our own trusted svg (the tutor sanitises model output; nothing model-written here)

const [scriptPath, outDir] = process.argv.slice(2);
const script = JSON.parse(readFileSync(scriptPath, 'utf8'));
mkdirSync(outDir, { recursive: true });
const TW = 2048, TH = Math.round(2048 / (script.aspect ?? 16 / 9)); // board texture (the display board's aspect)
const fontDir = script.font_dir;
// headless Chrome on this machine resolves system-ui to a serif face: system-ui is emulated by a sans (DejaVu Sans) for
// Latin, digits and maths symbols only (put in front of the guidelines' stack), so Arabic still comes from Noto Sans Arabic.
// Fonts go in as data URIs (file:// fonts are blocked in a setContent page).
const DJ = '/usr/share/fonts/truetype/dejavu';
const d64 = (p, mime) => `url("data:${mime};base64,${readFileSync(p).toString('base64')}")`;
const LAT = 'unicode-range:U+0000-024F,U+2000-22FF';
let fontCss = `@font-face{font-family:SystemUIEmu;src:${d64(`${DJ}/DejaVuSans.ttf`, 'font/ttf')};${LAT}}
@font-face{font-family:SystemUIEmu;font-weight:700;src:${d64(`${DJ}/DejaVuSans-Bold.ttf`, 'font/ttf')};${LAT}}`;
if (fontDir) fontCss += `@font-face{font-family:"Noto Sans Arabic";font-weight:400;src:${d64(`${fontDir}/noto-sans-arabic-arabic-400-normal.woff2`, 'font/woff2')}}
@font-face{font-family:"Noto Sans Arabic";font-weight:700;src:${d64(`${fontDir}/noto-sans-arabic-arabic-700-normal.woff2`, 'font/woff2')}}`;

const { chromium } = createRequire('/opt/node22/lib/node_modules/')('playwright');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const report = { items: [] };
const elements = [];

for (const item of script.items) {
  const spec = item.spec;
  let checks = null;
  if (spec.kind === 'svg') {
    const fixed = fixSvgLayout(spec.svg);
    checks = { moved_by_fixSvgLayout: fixed.moved, svgProblems: svgProblems(fixed.svg) };
    spec.svg = fixed.svg;
  }
  // the text block kind: a title and one result line, in the same STYLE (no list numbering for a single line)
  let html = spec.kind === 'text'
    ? renderVisualSpec({ kind: 'steps', title: spec.title, items: ['@@'], rtl: spec.rtl }, sanitize)
        .replace(/<ol>.*<\/ol>/, `<p class="result" style="font-size:20px;font-weight:700;color:#0b3d91;margin:12px 0 0">${spec.text}</p>`)
    : renderVisualSpec(spec, sanitize);
  // isolateEquations on the content only: run over the whole page (as the live tutor does) it also rewrites the CSS in
  // <style> ("box-sizing:border-box" looks like an equation run), which drops the font stack and the layout rules
  {
    const k = html.indexOf('</style>') + '</style>'.length;
    html = (html.slice(0, k) + isolateEquations(html.slice(k))).replace('font-family:system-ui', 'font-family:SystemUIEmu,system-ui');
  }
  // the whiteboard is the white background: no page or svg background fill
  html = html.replace('background:#fff}', 'background:transparent}').replace(/<rect width="(\d+)" height="(\d+)" fill="#ffffff"\/>/g, '');
  if (process.env.BOARD_DEBUG) writeFileSync(join(outDir, `${item.id}.html`), html);
  const [u0, v0, u1, v1] = item.rect;
  const pxW = Math.round((u1 - u0) * TW);
  const cssW = item.css_width ?? 360;
  const dpr = pxW / cssW;
  const page = await browser.newPage({ viewport: { width: cssW, height: 1200 }, deviceScaleFactor: dpr });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${fontCss} html,body{background:transparent!important;margin:0}</style></head><body>${html}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  // parts in reading order: h2, each li / p / .line / tr, then svg shapes (document order), then svg labels and small dots
  const parts = await page.evaluate(() => {
    const root = document.querySelector('.v');
    const r0 = root.getBoundingClientRect();
    const out = [];
    let k = 0;
    const tag = (el, kind) => { el.setAttribute('data-part', String(k)); const b = el.getBoundingClientRect(); out.push({ id: k++, kind, rtl: /[؀-ۿ]/.test(el.textContent || '') && !/^[\s0-9A-Za-z.,²³√()+\-−×÷=*/<>≤≥^]+$/.test(el.textContent || ''), box: [b.left - r0.left, b.top - r0.top, b.right - r0.left, b.bottom - r0.top], text: (el.textContent || '').trim().slice(0, 40) }); };
    root.querySelectorAll(':scope > h2, :scope li, :scope > p, :scope .line, :scope tr, :scope .tl > div').forEach((el) => tag(el, 'text'));
    const svg = root.querySelector('svg');
    if (svg) {
      svg.querySelectorAll('line, path, polyline, rect, circle, polygon').forEach((el) => {
        const small = el.tagName === 'circle' && Number(el.getAttribute('r')) <= 22;
        tag(el, small ? 'dot' : 'shape');
      });
      svg.querySelectorAll('text').forEach((el) => tag(el, 'label'));
    }
    return { parts: out, size: [r0.width, r0.height] };
  });
  // anchors (for highlight circles): bounding boxes of requested substrings
  const anchors = {};
  for (const [name, sub] of Object.entries(item.anchors ?? {})) {
    anchors[name] = await page.evaluate((sub) => {
      const root = document.querySelector('.v'); const r0 = root.getBoundingClientRect();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const i = n.textContent.indexOf(sub);
        if (i >= 0) { const rg = document.createRange(); rg.setStart(n, i); rg.setEnd(n, i + sub.length); const b = rg.getBoundingClientRect(); return [b.left - r0.left, b.top - r0.top, b.right - r0.left, b.bottom - r0.top]; }
      }
      return null;
    }, sub);
  }
  const [cw, ch] = parts.size;
  const root = await page.$('.v');
  const files = [];
  for (const p of parts.parts) {
    await page.evaluate((id) => {
      document.querySelectorAll('[data-part]').forEach((el) => { el.style.visibility = el.getAttribute('data-part') === String(id) ? 'visible' : 'hidden'; });
      document.querySelectorAll('li').forEach((el) => { el.style.listStyleType = el.getAttribute('data-part') === String(id) ? '' : 'none'; });
    }, p.id);
    const f = `${item.id}_p${String(p.id).padStart(2, '0')}.png`;
    await root.screenshot({ path: join(outDir, f), omitBackground: true });
    files.push(f);
  }
  // full still for the report
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${fontCss} html,body{background:#fff;margin:0}</style></head><body>${html.replace('background:transparent}', 'background:#fff}')}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await (await page.$('.v')).screenshot({ path: join(outDir, `${item.id}_still.png`) });
  await page.close();
  // board placement: the item keeps its aspect inside rect (top-aligned, right-aligned for rtl)
  const hUv = (ch * dpr) / TH;
  const top = v0, left = u0;
  // timing: parts share [t0, t1]: text by length, shapes by length, labels/dots short
  const weight = (p) => p.kind === 'text' ? Math.max(4, p.text.length) : p.kind === 'shape' ? 12 : 3;
  const tot = parts.parts.reduce((a, p) => a + weight(p), 0);
  let t = item.t0;
  const out = parts.parts.map((p, i) => {
    const d = (item.t1 - item.t0) * weight(p) / tot;
    if (item.part_times && item.part_times[i]) { t = item.part_times[i][0]; }
    const [x0, y0, x1, y1] = p.box;
    const mode = p.kind === 'text' ? (p.rtl ? 'wipe_rtl' : 'wipe_ltr') : p.kind === 'shape' ? ((x1 - x0) >= (y1 - y0) ? 'wipe_ltr' : 'wipe_ttb') : 'fade';
    const t1p = item.part_times && item.part_times[i] ? item.part_times[i][1] : t + d;
    const e = { src: files[i], mode, t0: +t.toFixed(3), t1: +t1p.toFixed(3), box: [x0 / cw, y0 / ch, x1 / cw, y1 / ch], kind: p.kind, text: p.text };
    t = t1p;
    return e;
  });
  const anchorsUv = Object.fromEntries(Object.entries(anchors).filter(([, b]) => b).map(([k, b]) => [k, [left + ((b[0] + b[2]) / 2 / cw) * (u1 - u0), top + ((b[1] + b[3]) / 2 / ch) * hUv, Math.max(b[2] - b[0], b[3] - b[1]) / cw * (u1 - u0)]]));
  elements.push({ type: 'parts', id: item.id, rect: [left, top, u1, top + hUv], parts: out, anchors: anchorsUv });
  report.items.push({ id: item.id, kind: spec.kind, rect_uv: [left, top, u1, top + hUv], parts: out.length, checks, anchors: anchorsUv });
}
await browser.close();
// highlights and zones from the script (a highlight can name an anchor of an item)
for (const h of script.highlights ?? []) {
  let at = h.at, r = h.r ?? 0.05;
  if (h.anchor) { const [id, name] = h.anchor.split('.'); const a = elements.find((e) => e.id === id)?.anchors?.[name]; if (a) { at = [a[0], a[1]]; r = Math.max(0.035, a[2] * 0.9); } }
  elements.push({ type: 'highlight', id: h.id, at, r, t0: h.t0, t1: h.t1, color: [0, 86, 210], width: 7 });
}
for (const z of script.zones ?? []) elements.push({ type: 'zone', id: z.id, rect: z.rect, t0: z.t0, t1: z.t1, color: [0, 86, 210] });
writeFileSync(join(outDir, 'board_spec.json'), JSON.stringify({ elements }, null, 1));
console.log(JSON.stringify(report, null, 1));

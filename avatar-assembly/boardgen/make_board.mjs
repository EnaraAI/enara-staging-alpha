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

const PART_TAGGER = () => {
  const root = document.querySelector('.v');
  const out = [];
  let k = 0;
  const tight = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); return rg.getBoundingClientRect(); };
  const tag = (el, kind) => { el.setAttribute('data-part', String(k)); const b = kind === 'text' ? tight(el) : el.getBoundingClientRect(); out.push({ id: k++, kind, rtl: /[\u0600-\u06FF]/.test(el.textContent || '') && !/^[\s0-9A-Za-z.,²³√()+\-−×÷=*/<>≤≥^]+$/.test(el.textContent || ''), box: [b.left, b.top, b.right, b.bottom], text: (el.textContent || '').trim().slice(0, 40) }); };
  root.querySelectorAll(':scope > h2, :scope li, :scope > p, :scope .line, :scope tr, :scope .tl > div').forEach((el) => tag(el, 'text'));
  const svg = root.querySelector('svg');
  if (svg) {
    svg.querySelectorAll('line, path, polyline, rect, circle, polygon').forEach((el) => tag(el, el.tagName === 'circle' && Number(el.getAttribute('r')) <= 22 ? 'dot' : 'shape'));
    svg.querySelectorAll('text').forEach((el) => tag(el, 'label'));
  }
  return out;
};
const textBoxes = (sub) => {  // bounding box of a substring (page coordinates)
  const walker = document.createTreeWalker(document.querySelector('.v'), NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const i = n.textContent.indexOf(sub);
    if (i >= 0) { const rg = document.createRange(); rg.setStart(n, i); rg.setEnd(n, i + sub.length); const b = rg.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; }
  }
  return null;
};

async function openPage(html, cssW, dpr, bg) {
  const page = await browser.newPage({ viewport: { width: cssW, height: 1400 }, deviceScaleFactor: dpr });
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${fontCss} html,body{background:${bg};margin:0}</style></head><body>${html}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

for (const item of script.items) {
  const spec = item.spec;
  let checks = null;
  if (spec.kind === 'svg') {
    const fixed = fixSvgLayout(spec.svg);
    checks = { moved_by_fixSvgLayout: fixed.moved, svgProblems: svgProblems(fixed.svg) };
    spec.svg = fixed.svg;
  }
  // text kinds in the same STYLE: "heading" (h2 only) and "line" (one result line, as mathVisuals' result)
  let html;
  if (spec.kind === 'heading' || spec.kind === 'line') {
    html = renderVisualSpec({ kind: 'steps', title: spec.kind === 'heading' ? spec.text : undefined, items: ['@@'], rtl: spec.rtl }, sanitize)
      .replace(/<ol>.*<\/ol>/, spec.kind === 'line' ? `<p class="result" style="font-size:20px;font-weight:700;color:#0b3d91;margin:0">${spec.text}</p>` : '');
  } else {
    html = renderVisualSpec(spec, sanitize);
  }
  // isolateEquations on the content only: run over the whole page (as the live tutor does) it also rewrites the CSS in
  // <style> ("box-sizing:border-box" looks like an equation run), which drops the font stack and the layout rules
  {
    const k = html.indexOf('</style>') + '</style>'.length;
    html = (html.slice(0, k) + isolateEquations(html.slice(k))).replace('font-family:system-ui', 'font-family:SystemUIEmu,system-ui');
  }
  html = html.replace('background:#fff}', 'background:transparent}').replace(/<rect width="(\d+)" height="(\d+)" fill="#ffffff"\/>/g, '');
  if (process.env.BOARD_DEBUG) writeFileSync(join(outDir, `${item.id}.html`), html);
  // 1) measure the content (union of the parts) at 1x; 2) scale it to fit the item's box on the board
  const cssW = item.css_width ?? 460;
  let page = await openPage(html, cssW, 1, 'transparent');
  let parts = await page.evaluate(PART_TAGGER);
  await page.close();
  const pad = 6;
  const U = [Math.min(...parts.map((p) => p.box[0])) - pad, Math.min(...parts.map((p) => p.box[1])) - pad,
             Math.max(...parts.map((p) => p.box[2])) + pad, Math.max(...parts.map((p) => p.box[3])) + pad];
  const [bx, by, bw, bh] = item.box;
  const dpr = Math.min((bw * TW) / (U[2] - U[0]), (bh * TH) / (U[3] - U[1]));
  page = await openPage(html, cssW, dpr, 'transparent');
  parts = await page.evaluate(PART_TAGGER);
  const clip = { x: U[0], y: U[1], width: U[2] - U[0], height: U[3] - U[1] };
  const anchors = {};
  for (const [name, sub] of Object.entries(item.anchors ?? {})) anchors[name] = await page.evaluate(textBoxes, sub);
  const files = [];
  for (const p of parts) {
    await page.evaluate((id) => {
      document.querySelectorAll('[data-part]').forEach((el) => { el.style.visibility = el.getAttribute('data-part') === String(id) ? 'visible' : 'hidden'; });
      document.querySelectorAll('li').forEach((el) => { el.style.listStyleType = el.getAttribute('data-part') === String(id) ? '' : 'none'; });
    }, p.id);
    const f = `${item.id}_p${String(p.id).padStart(2, '0')}.png`;
    await page.screenshot({ path: join(outDir, f), clip, omitBackground: true });
    files.push(f);
  }
  await page.close();
  page = await openPage(html.replace('background:transparent}', 'background:#fff}'), cssW, dpr, '#fff');
  await page.screenshot({ path: join(outDir, `${item.id}_still.png`), clip });
  await page.close();
  // placement inside the box: Arabic text to the right, maths/LTR to the left, pictures centred; vertically centred
  const wUv = (clip.width * dpr) / TW, hUv = (clip.height * dpr) / TH;
  const left = item.align === 'right' ? bx + bw - wUv : item.align === 'left' ? bx : bx + (bw - wUv) / 2;
  const top = by + (bh - hUv) / 2;
  const cw = clip.width, ch = clip.height;
  const rel = (b) => [(b[0] - U[0]) / cw, (b[1] - U[1]) / ch, (b[2] - U[0]) / cw, (b[3] - U[1]) / ch];
  const weight = (p) => p.kind === 'text' ? Math.max(4, p.text.length) : p.kind === 'shape' ? 12 : 3;
  const tot = parts.reduce((a, p) => a + weight(p), 0);
  let t = item.t0;
  const out = parts.map((p, i) => {
    const d = (item.t1 - item.t0) * weight(p) / tot;
    const r = rel(p.box);
    const mode = p.kind === 'text' ? (p.rtl ? 'wipe_rtl' : 'wipe_ltr') : p.kind === 'shape' ? ((r[2] - r[0]) * cw >= (r[3] - r[1]) * ch ? 'wipe_ltr' : 'wipe_ttb') : 'fade';
    const e = { src: files[i], mode, t0: +t.toFixed(3), t1: +(t + d).toFixed(3), box: r, kind: p.kind, text: p.text };
    t += d;
    return e;
  });
  const anchorsUv = Object.fromEntries(Object.entries(anchors).filter(([, b]) => b).map(([k, b]) => {
    const r = rel(b);
    return [k, [left + ((r[0] + r[2]) / 2) * wUv, top + ((r[1] + r[3]) / 2) * hUv, (r[2] - r[0]) * wUv, (r[3] - r[1]) * hUv]];
  }));
  elements.push({ type: 'parts', id: item.id, rect: [left, top, left + wUv, top + hUv], parts: out, anchors: anchorsUv });
  report.items.push({ id: item.id, kind: spec.kind, box: item.box, placed_uv: [left, top, left + wUv, top + hUv], dpr: +dpr.toFixed(3), parts: out.length, checks, anchors: anchorsUv });
}
await browser.close();
// highlights and zones from the script (a highlight can name an anchor of an item)
for (const h of script.highlights ?? []) {
  let at = h.at, r = h.r ?? 0.05;
  if (h.anchor) { const [id, name] = h.anchor.split('.'); const a = elements.find((e) => e.id === id)?.anchors?.[name]; if (a) { at = [a[0], a[1]]; r = Math.max(a[2] * TW, a[3] * TH) * 0.62 / TH; report.highlight = { anchor: h.anchor, at, r }; } }
  elements.push({ type: 'highlight', id: h.id, at, r, t0: h.t0, t1: h.t1, color: [0, 86, 210], width: 7 });
}
for (const z of script.zones ?? []) elements.push({ type: 'zone', id: z.id, rect: z.rect, t0: z.t0, t1: z.t1, color: [0, 86, 210] });
writeFileSync(join(outDir, 'board_spec.json'), JSON.stringify({ elements }, null, 1));
console.log(JSON.stringify(report, null, 1));

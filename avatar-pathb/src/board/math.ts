/**
 * Maths → image for the board.
 *
 * Two back-ends behind one function:
 *  - KaTeX (what the document asks for). KaTeX outputs HTML+CSS, not SVG, so we
 *    wrap its HTML in an SVG <foreignObject> with the KaTeX stylesheet and its
 *    fonts inlined as data: URLs, then rasterise the SVG into a canvas.
 *  - MathJax SVG (owner-approved fallback). Real SVG paths, no fonts, nothing
 *    that can taint the canvas.
 *
 * `auto` runs a self-test on start-up: KaTeX is used only if the result can be
 * drawn into a canvas WITHOUT tainting it (a tainted canvas cannot be uploaded
 * to WebGL as the board texture, nor exported for student.submit) and the
 * glyphs actually rendered with the KaTeX fonts. Otherwise MathJax is used.
 */

export type MathEngine = 'katex' | 'mathjax';

export interface MathImage {
  image: CanvasImageSource;
  width: number;
  height: number;
  /** Baseline offset from the top, px (approximate). */
  engine: MathEngine;
}

let chosen: MathEngine | null = null;
let chooseReason = '';

export function mathEngineInfo(): { engine: MathEngine | null; reason: string } {
  return { engine: chosen, reason: chooseReason };
}

export async function initMath(pref: 'auto' | MathEngine = 'auto'): Promise<MathEngine> {
  if (pref === 'mathjax') {
    chosen = 'mathjax';
    chooseReason = 'forced by ?math=mathjax';
    return chosen;
  }
  try {
    const probe = await renderKatex('x^2+3x=10', 96, '#000');
    const ok = checkCanvasUsable(probe);
    if (!ok.ok) throw new Error(ok.why);
    chosen = 'katex';
    chooseReason = pref === 'katex' ? 'forced by ?math=katex' : 'self-test passed (foreignObject, untainted, fonts rendered)';
  } catch (e) {
    if (pref === 'katex') {
      chosen = 'katex';
      chooseReason = `forced, but self-test failed: ${(e as Error).message}`;
    } else {
      chosen = 'mathjax';
      chooseReason = `KaTeX self-test failed: ${(e as Error).message}`;
    }
  }
  return chosen;
}

/** Render TeX to an image `heightPx` tall (font size ≈ heightPx). */
export async function renderMath(tex: string, fontPx: number, color: string): Promise<MathImage> {
  if (!chosen) await initMath();
  if (chosen === 'katex') {
    try {
      return await renderKatex(tex, fontPx, color);
    } catch (e) {
      console.warn('[math] KaTeX failed for', tex, e, '→ MathJax');
    }
  }
  return renderMathJax(tex, fontPx, color);
}

function checkCanvasUsable(m: MathImage): { ok: boolean; why: string } {
  const c = document.createElement('canvas');
  c.width = Math.ceil(m.width) + 4;
  c.height = Math.ceil(m.height) + 4;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(m.image, 2, 2);
  let data: Uint8ClampedArray;
  try {
    data = g.getImageData(0, 0, c.width, c.height).data;
  } catch {
    return { ok: false, why: 'canvas tainted by foreignObject SVG' };
  }
  let ink = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 100) ink++;
  const cover = ink / (c.width * c.height);
  if (ink === 0) return { ok: false, why: 'blank render' };
  // "x^2+3x=10" in KaTeX_Math/KaTeX_Main covers roughly 8–20 % of its box; a
  // fallback serif or tofu boxes land well outside that band.
  if (cover < 0.03 || cover > 0.35) return { ok: false, why: `unexpected ink coverage ${(cover * 100).toFixed(1)}%` };
  if (m.width < m.height * 2.5) return { ok: false, why: 'unexpected size' };
  return { ok: true, why: '' };
}

// ----------------------------------------------------------------- KaTeX path

let katexCss: Promise<string> | null = null;

/** KaTeX's CSS with every font URL replaced by a data: URL (an SVG image cannot fetch). */
function inlinedKatexCss(): Promise<string> {
  if (katexCss) return katexCss;
  katexCss = (async () => {
    const css = (await import('katex/dist/katex.min.css?raw')).default as string;
    const fontUrls = import.meta.glob('/node_modules/katex/dist/fonts/*.woff2', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
    const byName = new Map<string, string>();
    for (const [path, url] of Object.entries(fontUrls)) byName.set(path.split('/').pop()!, url);
    const dataUrls = new Map<string, string>();
    await Promise.all([...byName.entries()].map(async ([name, url]) => {
      const buf = await (await fetch(url)).arrayBuffer();
      dataUrls.set(name, `data:font/woff2;base64,${toBase64(new Uint8Array(buf))}`);
    }));
    // Keep only the woff2 source of each @font-face.
    return css.replace(/src:[^;}]*;?/g, (src) => {
      const m = src.match(/fonts\/([\w-]+\.woff2)/);
      const d = m && dataUrls.get(m[1]);
      return d ? `src:url(${d}) format("woff2");` : src;
    });
  })();
  return katexCss;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

let katexReady: Promise<typeof import('katex').default> | null = null;
async function getKatex() {
  if (!katexReady) {
    katexReady = (async () => {
      const k = (await import('katex')).default;
      // The page also needs the stylesheet + fonts to MEASURE the formula.
      await import('katex/dist/katex.min.css');
      return k;
    })();
  }
  return katexReady;
}

async function renderKatex(tex: string, fontPx: number, color: string): Promise<MathImage> {
  const katex = await getKatex();
  const css = await inlinedKatexCss();
  const html = katex.renderToString(tex, { output: 'html', throwOnError: true, displayMode: false });
  // Measure in the live DOM (same CSS, same fonts).
  const probe = document.createElement('div');
  probe.style.cssText = `position:absolute;left:-10000px;top:0;font-size:${fontPx}px;line-height:1.2;white-space:nowrap;direction:ltr`;
  probe.innerHTML = html;
  document.body.appendChild(probe);
  await document.fonts.ready;
  const fontsToWait = ['KaTeX_Main', 'KaTeX_Math', 'KaTeX_Size1'].map((f) => document.fonts.load(`${fontPx}px ${f}`, 'x2'));
  await Promise.all(fontsToWait);
  const r = probe.getBoundingClientRect();
  document.body.removeChild(probe);
  const w = Math.ceil(r.width) + 8;
  const h = Math.ceil(r.height) + 8;
  const xhtml = new XMLSerializer().serializeToString(htmlToXhtml(html));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="${w}" height="${h}"><div xmlns="http://www.w3.org/1999/xhtml" style="font-size:${fontPx}px;line-height:1.2;color:${color};white-space:nowrap;direction:ltr;padding:4px"><style>${css}</style>${xhtml}</div></foreignObject></svg>`;
  const img = await loadSvg(svg);
  return { image: img, width: w, height: h, engine: 'katex' };
}

function htmlToXhtml(html: string): Node {
  const doc = document.implementation.createHTMLDocument('');
  const d = doc.createElement('div');
  d.innerHTML = html;
  const frag = doc.createDocumentFragment();
  while (d.firstChild) frag.appendChild(d.firstChild);
  const wrap = doc.createElementNS('http://www.w3.org/1999/xhtml', 'span');
  wrap.appendChild(frag);
  return wrap;
}

function loadSvg(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('SVG image failed to load'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

// --------------------------------------------------------------- MathJax path

interface MJ {
  convert(tex: string): string;
}
let mj: Promise<MJ> | null = null;
function getMathJax(): Promise<MJ> {
  if (mj) return mj;
  mj = (async () => {
    const [{ mathjax }, { TeX }, { SVG }, { liteAdaptor }, { RegisterHTMLHandler }] = await Promise.all([
      import('mathjax-full/js/mathjax.js'),
      import('mathjax-full/js/input/tex.js'),
      import('mathjax-full/js/output/svg.js'),
      import('mathjax-full/js/adaptors/liteAdaptor.js'),
      import('mathjax-full/js/handlers/html.js'),
    ]);
    await Promise.all([
      import('mathjax-full/js/input/tex/base/BaseConfiguration.js'),
      import('mathjax-full/js/input/tex/ams/AmsConfiguration.js'),
    ]);
    const adaptor = liteAdaptor();
    RegisterHTMLHandler(adaptor);
    const doc = mathjax.document('', {
      InputJax: new TeX({ packages: ['base', 'ams'] }),
      OutputJax: new SVG({ fontCache: 'none' }),
    });
    return {
      convert(tex: string) {
        const node = doc.convert(tex, { display: false, em: 16, ex: 8, containerWidth: 1280 });
        return adaptor.innerHTML(node);
      },
    };
  })();
  return mj;
}

async function renderMathJax(tex: string, fontPx: number, color: string): Promise<MathImage> {
  const m = await getMathJax();
  let svg = m.convert(tex);
  // MathJax sizes the SVG in ex; 1ex ≈ 0.45em for its TeX fonts.
  const ex = fontPx * 0.45;
  const wm = svg.match(/width="([\d.]+)ex"/);
  const hm = svg.match(/height="([\d.]+)ex"/);
  const w = Math.ceil((wm ? +wm[1] : 10) * ex) + 8;
  const h = Math.ceil((hm ? +hm[1] : 2) * ex) + 8;
  svg = svg
    .replace(/width="[\d.]+ex"/, `width="${w - 8}"`)
    .replace(/height="[\d.]+ex"/, `height="${h - 8}"`)
    .replace(/currentColor/g, color)
    .replace(/style="[^"]*vertical-align[^"]*"/, '');
  if (!/xmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  const img = await loadSvg(svg);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(img, 4, 4, w - 8, h - 8);
  return { image: c, width: w, height: h, engine: 'mathjax' };
}

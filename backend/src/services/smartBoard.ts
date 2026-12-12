// smartScreen (owner go, 5 Dec 2026; PLAN_SMART_SCREEN.md, "إضافة 5 ديسمبر"). Switch: ENARA_ENGINE_V2 smartScreen (named-only, off).
//
// The live call's board, next to the tutor, in place of the Visual Aid panel, for every subject. Its graphics come from the visual
// engine (avatarVisuals.ts: the same spec kinds, layout checks and Arabic equation isolation), drawn by the tutor's own model (the
// OpenAI-compatible adapter: the main model, then its fallback; never Anthropic). What is new:
//   1. the board is BUILT UP while the tutor talks: every spec has ordered parts (rows, items, steps, lines, events, SVG groups marked
//      data-step), and each sentence that starts with a board tag [b:next] reveals the next part as that sentence starts; the part
//      being talked about is outlined, earlier parts dim slightly;
//   2. light motion only, in CSS/SVG (appear, highlight, an arrow moving along a path, particles moving, a bar growing): no video;
//   3. the board tags are removed from the reply before anything is shown, stored or spoken (the same filter as the gesture tags);
//   4. "look at the board" always comes with a board item: such a sentence reveals the next part even without a tag (and, with no
//      board on screen, starts one).
// The board page runs in a sandboxed frame (scripts allowed, no same-origin: no access to the app). Its only script is ours: it
// shows parts up to the step the app posts. Model text is escaped; the model's SVG is sanitised.
import { timingSafeEqual } from 'crypto';
import { engineV2 } from './engineV2';
import { getConfig } from '../config/env';
import { seedLearner, testSessionAllowed } from '../maintenance/testSession';
import { GestureTagFilter, refersToBoard } from './liveGestures';
import { stripTashkeel } from './tashkeel';
import { drawMath } from './mathVisuals';
import { pictureIndex } from './kidsPictures';
import { parseVisualSpec, type VisualSpec } from './visualSpec';
import { MATH_SPEC_FORMAT } from './mathVisuals';

export const smartScreenOn = (): boolean => engineV2('smartScreen');

// The proof lessons on lms-test (owner: the switch stays off; the board on only for a test learner's calls). A call starts with the
// board when ALL of these hold: X-Enara-Smart-Screen: on; X-Enara-Ci-Token equal to MAINTENANCE_CI_TOKEN (constant time); the
// test-session guard (maintenance/testSession.ts: maintenance switch, the test cluster or an isolated staging server, no production
// marker); and the signed-in account is an unchanged seed learner (seedLearner). Anything else: no override.
export const SMART_SCREEN_TEST_HEADER = 'x-enara-smart-screen';
export const SMART_SCREEN_CI_HEADER = 'x-enara-ci-token';
export async function ciSmartScreenOverride(headers: Record<string, unknown>, email: string | undefined, env: NodeJS.ProcessEnv = process.env, mongoUri?: string): Promise<boolean> {
  if (headers[SMART_SCREEN_TEST_HEADER] !== 'on' || !email) return false;
  const token = env.MAINTENANCE_CI_TOKEN;
  if (typeof token !== 'string' || token.length < 32) return false;
  const given = Buffer.from(typeof headers[SMART_SCREEN_CI_HEADER] === 'string' ? (headers[SMART_SCREEN_CI_HEADER] as string) : '');
  const expected = Buffer.from(token);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  try { mongoUri ??= getConfig().mongoUri; } catch { return false; }
  if (!testSessionAllowed(env, mongoUri)) return false;
  return seedLearner(email).then(() => true, () => false);
}

export type BoardSpec = Exclude<VisualSpec, { kind: 'none' }>;

// ---------------------------------------------------------------------------------------------------------------------
// 1. What the drawing model is asked for (on top of the visual engine's own format and rules).

// Owner rule (7 Dec 2026): the board is for GRAPHICS and visual explanations ONLY: diagrams, drawings, light animation and visual
// metaphors that explain the idea, built up step by step with the speech. No text-heavy content (no paragraphs, no summary sentence
// under the drawing); only short labels on the drawing, and an equation only as part of a visual (a balance for س + 9 = 4). The board
// shows what the tutor is explaining right now. Board safety (12 Dec 2026): it is drawn from the lesson and the tutor's reply only,
// never from the learner's words (services/boardSafety.ts).
export const BOARD_FORMAT = `Reply with ONLY one JSON object, no Markdown fences. Write "kind" first, then "title", then the drawing.
THE BOARD SHOWS GRAPHICS ONLY: a drawing, a diagram or a visual metaphor that explains the idea. No sentences, no paragraphs, no
summary or note under it, no tables or bullet text. Text only as short labels ON the drawing (at most 4 words each, at most 8 labels)
and a short title (at most 6 words). Write it in the language of the tutor's reply ("rtl":true when it is in Arabic).
Shapes you may use:
{"kind":"svg","title":"...","svg":"<svg viewBox=\\"0 0 600 360\\" width=\\"100%\\" xmlns=\\"http://www.w3.org/2000/svg\\">...</svg>"}   (a real picture: a process, a cycle, where things are, particles, forces, a comparison drawn as pictures)
${MATH_SPEC_FORMAT}
{"kind":"list","title":"...","items":[{"term":"...","picture":"apple"}]}   (only for words with a picture each: "picture" is one simple English word, the term at most 3 words)
For a maths equation with one unknown ALWAYS use "equation" (a balance, solved step by step); for a number line, fractions or a shape
with measurements ALWAYS use those shapes (code draws them exactly; never draw them in svg).
THE BOARD IS BUILT UP PART BY PART while the tutor explains, in the order of the explanation:
- in "svg": wrap each part in <g data-step="1">, <g data-step="2"> ... in explaining order (2 to 6 parts; the background needs no
  data-step). Light motion is allowed with these classes only: class="flow" on a path or line (an arrow moving along it: a cycle, a
  flow), class="grow" on a bar rect (it grows up), class="drift" on small circles (particles moving; add data-speed="1", "2" or "3"
  for faster). No other animation.
- KEEP IT SMALL AND FAST (the board appears while you write it): the whole svg under about 2,000 characters, each part a few
  simple shapes (circle, rect, line, path, ellipse, polygon) and at most one label; no gradients, filters, shadows, patterns,
  defs or decoration; the first part early in the svg.
- svg rules: shapes first, labels font-size 14 to 18, labels at least 14px from each other and from lines (never draw a line,
  arrow or path across a label: put the label beside it), 24px margin inside the
  viewBox, white background, blue #0056D2 accents.`;

/** What the board draws (owner, 12 Dec 2026: board safety): what the TUTOR's reply explains, inside the lesson. The student's words are
 *  never given to the drawing model (services/boardSafety.ts: a misheard or off-lesson sentence once became the board's title). */
export function boardDrawPrompt(params: { tutor: string; lesson?: string; background?: string }): string {
  return (
    'You draw the smart board next to an AI tutor who is talking with a school student (a child).\n\n' +
    (params.lesson ? `<lesson>${params.lesson}</lesson>\n` : '') +
    (params.background ? `<tutor_said_before>${params.background}</tutor_said_before>\n` : '') +
    `<tutor_reply>${params.tutor}</tutor_reply>\n\n` +
    "DRAW WHAT THE TUTOR'S REPLY EXPLAINS, and only that: its idea, its example, its numbers and its words, inside this lesson. The " +
    "title and every label use only words from the lesson and from the tutor's reply. You are not shown the student's words: never " +
    'guess them. What the tutor said before is background only (what "it" refers to). If the reply does not explain something from ' +
    'the lesson (a greeting, small talk, praise only, asking the student to say it again, bringing the student back to the lesson, a ' +
    'refusal), reply with exactly {"kind":"none"}. Everything is for children: nothing about smoking, alcohol, drugs, weapons, ' +
    'violence, or bodies in a sexual way; in doubt, {"kind":"none"}.\n'
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. The board page.

const esc = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const BOARD_STYLE = `<style>
*{box-sizing:border-box;max-width:100%}
html,body{margin:0;background:transparent}
body{font-family:"IBM Plex Sans Arabic","Source Sans 3",system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;color:#0d1a33;font-size:19px;line-height:1.5}
.v{padding:6px 4px 24px;transform-origin:top center;transition:font-size .25s}
body.zoom .v{font-size:24px}
h2{margin:0 0 12px;font-size:1.05em;font-weight:600;color:#55647d}
table{border-collapse:separate;border-spacing:0 6px;width:100%}
th{background:#eef4ff;color:#0b3d91;font-weight:600}
th,td{padding:8px 12px;text-align:start;vertical-align:top}
td{background:#fff;border-block:1px solid #e3e9f3}
td:first-child{border-inline-start:1px solid #e3e9f3;border-start-start-radius:10px;border-end-start-radius:10px}
td:last-child{border-inline-end:1px solid #e3e9f3;border-start-end-radius:10px;border-end-end-radius:10px}
ol,ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px}
.part{border-radius:14px;padding:6px 12px;position:relative}
.n{display:inline-grid;place-items:center;min-width:1.6em;height:1.6em;border-radius:99px;background:#5b8fe6;color:#fff;font-size:.75em;font-weight:600;margin-inline-end:12px;vertical-align:.1em}
.term{font-weight:600;color:#0b3d91}
.pic{width:72px;height:72px;object-fit:contain;vertical-align:middle;margin-inline-end:12px;background:#fff;border-radius:12px;border:1px solid #e3e9f3}
.who{font-weight:600;color:#0056D2;margin-inline-end:10px}
.tl{position:relative;padding-inline-start:26px}
.tl:before{content:"";position:absolute;inset-inline-start:9px;top:6px;bottom:6px;width:3px;border-radius:2px;background:#bcd3f7}
.tl .part:before{content:"";position:absolute;inset-inline-start:-22px;top:.85em;width:12px;height:12px;border-radius:99px;background:#0056D2;box-shadow:0 0 0 4px #eef4ff}
.when{font-weight:700;color:#d97706;display:block;font-size:.85em}
.note,.cap{margin:12px 0 0;color:#475569;font-size:.85em}
.math{font-family:"Noto Naskh Arabic","IBM Plex Sans Arabic",serif;font-size:1.25em}
svg{width:100%;height:auto;display:block;max-height:62vh}
/* The build-up: hidden until revealed; the part being talked about is outlined; earlier parts dim a little. */
[data-step]{opacity:0;transform:translateY(6px);transition:opacity .45s ease,transform .45s ease,filter .3s}
[data-step].on{opacity:1;transform:none}
[data-step].on.past{opacity:.6}
body.still [data-step]{transition:none}
.part.now{background:#fff;outline:2px solid #0056D2;box-shadow:0 18px 34px -22px rgba(7,21,48,.55)}
.part.now .n{background:#0056D2}
g[data-step]{transform:none}
g[data-step].now{filter:drop-shadow(0 0 6px rgba(0,86,210,.75))}
/* Light motion (CSS/SVG only). */
.flow{stroke-dasharray:10 8;animation:flow 1.2s linear infinite}
@keyframes flow{to{stroke-dashoffset:-36}}
.grow{transform-box:fill-box;transform-origin:50% 100%;transform:scaleY(0)}
.on .grow{animation:grow .9s ease-out .15s forwards}
@keyframes grow{to{transform:scaleY(1)}}
.drift{transform-box:fill-box;animation:drift 1.4s ease-in-out infinite alternate}
.drift:nth-child(3n){animation-delay:-.5s}.drift:nth-child(3n+1){animation-delay:-.9s;animation-direction:alternate-reverse}
[data-speed="2"] .drift,.drift[data-speed="2"]{animation-duration:.8s}
[data-speed="3"] .drift,.drift[data-speed="3"]{animation-duration:.4s}
@keyframes drift{0%{transform:translate(-3px,2px)}50%{transform:translate(3px,-3px)}100%{transform:translate(-2px,-1px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}.grow{transform:none}}
</style>`;

// Ours only (the model's text is escaped and its SVG sanitised): show the parts up to the step the app posts. The board streams: the
// app posts each newer version of the same drawing ({board:'content', html}: more parts, the same id) and only the drawing inside
// is replaced, so the frame never reloads and the parts already shown stay on without animating again.
const BOARD_SCRIPT = `<script>
(function(){
  var els=[],parts=0,last=[0,0,false];
  function scan(){els=[].slice.call(document.querySelectorAll('[data-step]'));parts=els.reduce(function(m,e){return Math.max(m,+e.getAttribute('data-step')||0)},0);}
  function show(upto,focus,zoom){
    last=[upto,focus,zoom];
    els.forEach(function(e){var s=+e.getAttribute('data-step')||0;
      e.classList.toggle('on',s<=upto);e.classList.toggle('now',s===focus);e.classList.toggle('past',s<focus);});
    document.body.classList.toggle('zoom',!!zoom);
    var f=document.querySelector('.now');if(f&&f.scrollIntoView)f.scrollIntoView({block:'nearest',behavior:'smooth'});
  }
  window.addEventListener('message',function(e){var d=e.data;if(e.source!==parent||!d)return;
    if(d.board==='show'){show(+d.upto||0,+d.focus||0,d.zoom);return;}
    if(d.board==='content'&&typeof d.html==='string'){
      var v=document.querySelector('.v'),nv=new DOMParser().parseFromString(d.html,'text/html').querySelector('.v');if(!v||!nv)return;
      document.body.classList.add('still');v.innerHTML=nv.innerHTML;scan();show(last[0],last[1],last[2]);
      setTimeout(function(){document.body.classList.remove('still')},60);parent.postMessage({board:'ready',parts:parts},'*');}
  });
  scan();
  parent.postMessage({board:'ready',parts:parts},'*');
})();
</script>`;

const step = (n: number) => ` data-step="${n}"`;

/** The drawing's own white background (its first element, the size of the whole picture) is left out on the board: before the first
 *  part appears it showed as an empty white box (maths re-test, 7 Dec 2026); the board's paper is the background. */
export function dropBackground(svg: string): string {
  return svg.replace(/^(\s*<svg\b[^>]*>\s*)<rect\b(?=[^>]*\bwidth=["']?(?:100%|[4-9]\d\d|1\d\d\d)\b)(?=[^>]*\bfill=["']?(?:#fff\b|#ffffff\b|white\b))[^>]*?(?:\/>|>\s*<\/rect>)/i, '$1');
}
const ARABIC = /[\u0600-\u06FF]/;

/** The board page for a spec: its parts marked data-step 1..n in order (the title stays visible). */
export function renderBoardSpec(spec: BoardSpec, sanitizeSvg: (svg: string) => string, opts: { isolate?: (html: string) => string; pictures?: Map<string, string>; id?: string; rev?: number } = {}): { html: string; parts: number } {
  // An Arabic board is right to left even when the model left out "rtl" (maths re-test: the title read "س + 4 = 9", English header).
  if (!spec.rtl && ARABIC.test(spec.title ?? '')) spec = { ...spec, rtl: true };
  const pictures = opts.pictures ?? pictureIndex();
  const isolate = opts.isolate ?? ((h: string) => h);
  const out: string[] = [];
  let n = 0;
  if (spec.title) out.push(`<h2>${esc(spec.title)}</h2>`);
  const num = (i: number) => `<span class="n">${spec.rtl ? (i + 1).toLocaleString('ar-EG') : i + 1}</span>`;
  switch (spec.kind) {
    case 'table':
      out.push(
        '<table>' +
          (spec.headers.some(Boolean) ? `<thead><tr>${spec.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` : '') +
          `<tbody>${spec.rows.map((r) => `<tr class="part"${step(++n)}>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
      );
      break;
    case 'list':
      out.push(`<ul>${spec.items.map((i) => {
        const slug = i.picture ? pictures.get(i.picture.toLowerCase().trim().replace(/\s+/g, '_')) : undefined;
        const pic = slug ? `<img class="pic" alt="" src="/kids/pics/${encodeURIComponent(slug)}.svg">` : '';
        return `<li class="part"${step(++n)}>${pic}<span class="term">${esc(i.term)}</span>${i.detail ? ` — ${esc(i.detail)}` : ''}</li>`;
      }).join('')}</ul>`);
      break;
    case 'steps':
      out.push(`<ol>${spec.items.map((i, k) => `<li class="part"${step(++n)}>${num(k)}<span class="math">${esc(i)}</span></li>`).join('')}</ol>`);
      break;
    case 'dialogue':
      out.push(`<ul>${spec.lines.map((l) => `<li class="part"${step(++n)}><span class="who">${esc(l.speaker)}</span>${esc(l.text)}</li>`).join('')}</ul>`);
      break;
    case 'timeline':
      out.push(`<div class="tl"><ul>${spec.items.map((i) => `<li class="part"${step(++n)}>${i.when ? `<span class="when">${esc(i.when)}</span>` : ''}${esc(i.text)}</li>`).join('')}</ul></div>`);
      break;
    case 'math': {
      // Drawn and worked out by code (mathVisuals.ts): the drawing, then its result.
      // An equation's balance carries its own steps (<g data-step>); the other drawings are one part, then their result.
      const m = drawMath(spec.math, Boolean(spec.rtl));
      const own = [...m.svg.matchAll(/\sdata-step="(\d+)"/g)].map((x) => Number(x[1]));
      if (own.length) { n = Math.max(...own); out.push(sanitizeSvg(dropBackground(m.svg))); } else out.push(`<div class="part"${step(++n)}>${sanitizeSvg(m.svg)}</div>`);
      if (m.result) out.push(`<p class="part math"${step(++n)} style="font-weight:700;color:#0b3d91">${esc(m.result)}</p>`);
      break;
    }
    case 'svg': {
      const svg = sanitizeSvg(dropBackground(spec.svg));
      const steps = [...svg.matchAll(/\sdata-step\s*=\s*["']?(\d+)/gi)].map((m) => Number(m[1])).filter((s) => s >= 1 && s <= 12);
      if (steps.length) {
        n = Math.max(...steps);
        out.push(svg);
      } else {
        // No parts marked: the whole picture is one part.
        out.push(`<div${step(++n)}>${svg}</div>`);
      }
      break;
    }
  }
  // Owner rule (graphics only): no note or caption under the drawing.
  const meta = opts.id ? `<meta name="enara-board-id" content="${esc(opts.id)}"><meta name="enara-board-rev" content="${opts.rev ?? 0}">` : '';
  const html = `<!doctype html><html${spec.rtl ? ' dir="rtl" lang="ar"' : ' lang="en"'}><head><meta charset="utf-8"><meta name="enara-board" content="${n}">${meta}` +
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&family=Noto+Naskh+Arabic:wght@500&family=Source+Sans+3:wght@400;600&display=swap">' +
    `${BOARD_STYLE}</head><body><div class="v">${isolate(out.join(''))}</div>${BOARD_SCRIPT}</body></html>`;
  return { html, parts: n };
}

// ---------------------------------------------------------------------------------------------------------------------
// 2b. Graphics only (owner rule, 7 Dec 2026): a board that is mostly text is repaired when it can be (a long title cut, a picture list
//     without its details) and otherwise rejected (the drawing model gets one redo with the reasons; then no board).

const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;
const svgLabels = (svg: string) => [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, ' ').trim()).filter(Boolean);
const DRAWN = /<(path|rect|circle|ellipse|line|polyline|polygon|image|use)\b/i;
export const BOARD_LIMITS = { title: 8, label: 5, labelChars: 32, labels: 10, labelWords: 40, term: 4 } as const;

/** Why a board is text rather than a picture (empty: fine). */
export function boardTextProblems(spec: BoardSpec): string[] {
  const p: string[] = [];
  if (spec.title && words(spec.title) > BOARD_LIMITS.title) p.push(`the title is a sentence: at most ${BOARD_LIMITS.title - 2} words`);
  switch (spec.kind) {
    case 'table': case 'steps': case 'dialogue': case 'timeline':
      p.push(`a text board ("${spec.kind}"): the board shows graphics only. Draw it as a picture ("svg" with parts) or a code-drawn maths shape, with short labels only`);
      break;
    case 'list':
      if (spec.items.some((i) => !i.picture)) p.push('a list without pictures is text: give every item a "picture", or draw it as an "svg"');
      if (spec.items.some((i) => words(i.term) > BOARD_LIMITS.term || i.detail)) p.push('list items are labels only: at most 3 words, no detail');
      break;
    case 'svg': {
      const labels = svgLabels(spec.svg);
      if (/<foreignObject\b/i.test(spec.svg)) p.push('no text blocks (foreignObject) in the drawing');
      if (!DRAWN.test(spec.svg.replace(/<rect\b[^>]*width="(100%|600)"[^>]*>/gi, ''))) p.push('there is no drawing, only text: draw the idea with shapes');
      const long = labels.filter((l) => words(l) > BOARD_LIMITS.label || l.length > BOARD_LIMITS.labelChars);
      if (long.length) p.push(`labels must be short (at most 4 words): "${long[0].slice(0, 40)}" is a sentence`);
      if (labels.length > BOARD_LIMITS.labels) p.push(`too much text: ${labels.length} labels (at most 8)`);
      else if (labels.reduce((n, l) => n + words(l), 0) > BOARD_LIMITS.labelWords) p.push('too much text on the drawing: fewer, shorter labels');
      break;
    }
    case 'math':
      break;
  }
  return p;
}

/** The board without what can be dropped (the note, the caption, a picture list's details; a long title cut to 6 words), and what is
 *  still wrong after that (empty: show it). */
export function repairBoardSpec(spec: BoardSpec): { spec: BoardSpec; problems: string[] } {
  let s = { ...spec } as BoardSpec & { note?: string; caption?: string };
  delete s.note;
  if ('caption' in s) delete s.caption;
  if (s.title && words(s.title) > BOARD_LIMITS.title) s.title = s.title.trim().split(/\s+/).slice(0, BOARD_LIMITS.title - 2).join(' ');
  if (s.kind === 'list' && s.items.every((i) => i.picture)) s = { ...s, items: s.items.map((i) => ({ term: i.term.trim().split(/\s+/).slice(0, 3).join(' '), picture: i.picture })) };
  return { spec: s, problems: boardTextProblems(s) };
}

// ---------------------------------------------------------------------------------------------------------------------
// 2c. The board while it is being written (problem 3, 7 Dec 2026: the first item in under 2 s). The drawing model's JSON is read as it
//     streams: the title as soon as it is complete, then every finished part (a list item, an svg <g data-step> group, a code-drawn
//     maths shape once its numbers are in).

/** The longest prefix of `text` that closes into valid JSON: cut after the last finished value, then close what is open. */
function closedPrefix(text: string): string | null {
  const stack: string[] = [];
  let inStr = false; let escp = false; let best: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escp) escp = false;
      else if (ch === '\\') escp = true;
      else if (ch === '"') { inStr = false; if (stack[stack.length - 1] === '[') best = text.slice(0, i + 1) + [...stack].reverse().map((c) => (c === '{' ? '}' : ']')).join(''); }
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') {
      stack.pop();
      best = text.slice(0, i + 1) + [...stack].reverse().map((c) => (c === '{' ? '}' : ']')).join('');
      if (!stack.length) return best;
    }
  }
  return best;
}
const jsonString = (raw: string): string | null => { try { return JSON.parse(`"${raw}"`) as string; } catch { return null; } };

/** What the board can show of a reply still being written (null: nothing yet, not even a title). */
export function partialBoardSpec(text: string): BoardSpec | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  const body = text.slice(start);
  const kind = /"kind"\s*:\s*"(\w+)"/.exec(body)?.[1];
  const rawTitle = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(body)?.[1];
  const title = rawTitle !== undefined ? jsonString(rawTitle) ?? undefined : undefined;
  if (!kind || !title) return null;
  const rtl = /"rtl"\s*:\s*true/.test(body) || /[\u0600-\u06FF]/.test(title);
  const bare = { kind: 'list', title, rtl, items: [] } as unknown as BoardSpec; // the title alone
  if (kind === 'svg') {
    const at = /"svg"\s*:\s*"/.exec(body);
    if (!at) return bare;
    const rest = body.slice(at.index + at[0].length);
    const end = /(?:^|[^\\])(?:\\\\)*"/.exec(rest);
    let raw = end ? rest.slice(0, end.index + end[0].length - 1) : rest;
    if (!end) {
      // Unfinished: up to the last finished part, then the svg closed.
      // (some models write "<\\/g>" in JSON)
      const cut = Math.max(raw.lastIndexOf('</g>') + 4, raw.lastIndexOf('<\\/g>') + 5);
      if (cut < 5) return bare;
      raw = `${raw.slice(0, cut)}</svg>`;
    }
    const svg = jsonString(raw);
    return svg && /^<svg\b[\s\S]*<\/svg>$/i.test(svg.trim()) ? ({ kind: 'svg', title, rtl, svg: svg.trim() } as BoardSpec) : bare;
  }
  const closed = closedPrefix(body);
  const spec = closed ? parseVisualSpec(closed) : null;
  return spec && spec.kind !== 'none' ? ({ ...spec, title, rtl } as BoardSpec) : bare;
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. The board tags in the tutor's reply.

export const BOARD_TAG = 'next';

/** The tutor's instruction for this turn: a board being built for the answer, one already on screen, or none. */
export function boardPrompt(state: 'new' | 'shown' | 'none'): string {
  const tag =
    'BOARD TAGS (required): the drawing appears on the board ONLY through your tags. Start EVERY sentence that explains the NEXT part of ' +
    'the drawing with [b:next] (the part appears as you start that sentence): explain the parts in order, one sentence per part, ' +
    'starting with your first or second sentence, at most 6 tags. Example: "[b:next] أولًا، تُسخِّن الشمس ماء البحر." Only a sentence ' +
    'with [b:next] may say "look at the board" (انظر إلى السبورة). The tags are removed before the student sees or hears anything: ' +
    'never mention them, put nothing else in [b:...], and keep any other tag or hidden line exactly as you were told.';
  if (state === 'new') return `A drawing of what you are explaining is being put on the student's board right now, built up part by part in the order of your explanation (its stages, steps or parts). ${tag}`;
  if (state === 'shown') return `The student's board still shows the drawing from before; if you explain more of it, ${tag}`;
  return `There is no drawing on the board right now: do not tell the student to look at the board unless you start your reply with ${'[SHOW]'}. If you do start with [SHOW], a drawing is built on the board while you talk: then ${tag}`;
}

const ENDS_SENTENCE = /[.!?؟…]["')\]»]*\s*$/;

/** One reply's board tags: removed from every model stream (wrap), and for each spoken sentence, in order, whether it reveals the
 *  next part (next). "Look at the board" reveals the next part too (a board reference never comes without a board item). */
export class LiveBoard {
  private readonly sources: { filter: GestureTagFilter<'next'>; cursor: number; lastAt: number }[] = [];
  private prevEnded = true;
  readonly reveals: { sentence: string; reveal: boolean; rule: 'tag' | 'board reference' | 'none' }[] = [];

  async *wrap(stream: AsyncIterable<string>): AsyncGenerator<string> {
    const filter = new GestureTagFilter<'next'>('b', (name) => name === BOARD_TAG);
    this.sources.unshift({ filter, cursor: 0, lastAt: -1 });
    for await (const chunk of stream) { const out = filter.push(chunk); if (out) yield out; }
    const tail = filter.end();
    if (tail) yield tail;
  }

  private tagged(sentence: string): boolean {
    const key = sentence.trim().slice(0, 24);
    if (!key) return false;
    for (const src of this.sources) {
      const pos = src.filter.clean.indexOf(key, src.cursor);
      if (pos < 0) continue;
      const tags = src.filter.tags.filter((t) => t.at > src.lastAt && t.at <= pos);
      src.lastAt = pos;
      src.cursor = pos + key.length;
      return tags.some((t) => t.label === BOARD_TAG);
    }
    return false;
  }

  /** Whether the next spoken sentence reveals the board's next part (a piece continuing a sentence never does). */
  next(sentence: string): boolean {
    const tag = this.tagged(sentence);
    const continues = !this.prevEnded;
    this.prevEnded = ENDS_SENTENCE.test(sentence);
    const plain = stripTashkeel(sentence); // fushaTashkeel: a fully vowelled "look at the board" still counts
    const rule = tag ? 'tag' : !continues && refersToBoard(plain) && /السبورة|سبورة|board|look/i.test(plain) ? 'board reference' : 'none';
    this.reveals.push({ sentence, reveal: rule !== 'none', rule });
    return rule !== 'none';
  }
}

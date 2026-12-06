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
import { VISUAL_SPEC_FORMAT, type VisualSpec } from './visualSpec';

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

export const BOARD_FORMAT = `${VISUAL_SPEC_FORMAT}
THE BOARD IS BUILT UP PART BY PART while the tutor explains, in the order of the explanation:
- table rows, list items, steps, dialogue lines and timeline events appear one by one: put them in the order they will be explained (at most 6);
- in "list" items you may add "picture":"<one simple English word>" (apple, cat, rain, sun ...) for a picture of a word;
- in "svg": wrap each part in <g data-step="1">, <g data-step="2"> ... in explaining order (at most 6; the background and frame need no data-step).
  Light motion is allowed with these classes only: class="flow" on a path or line (an arrow moving along it: a cycle, a flow), class="grow"
  on a bar rect (it grows up), class="drift" on small circles (particles moving; add data-speed="1", "2" or "3" for faster). No other animation.`;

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

// Ours only (the model's text is escaped and its SVG sanitised): show the parts up to the step the app posts.
const BOARD_SCRIPT = `<script>
(function(){
  var els=[].slice.call(document.querySelectorAll('[data-step]'));
  var parts=els.reduce(function(m,e){return Math.max(m,+e.getAttribute('data-step')||0)},0);
  function show(upto,focus,zoom){
    els.forEach(function(e){var s=+e.getAttribute('data-step')||0;
      e.classList.toggle('on',s<=upto);e.classList.toggle('now',s===focus);e.classList.toggle('past',s<focus);});
    document.body.classList.toggle('zoom',!!zoom);
    var f=document.querySelector('.now');if(f&&f.scrollIntoView)f.scrollIntoView({block:'nearest',behavior:'smooth'});
  }
  window.addEventListener('message',function(e){var d=e.data;if(e.source!==parent||!d||d.board!=='show')return;show(+d.upto||0,+d.focus||0,d.zoom);});
  parent.postMessage({board:'ready',parts:parts},'*');
})();
</script>`;

const step = (n: number) => ` data-step="${n}"`;

/** The board page for a spec: its parts marked data-step 1..n in order (the title stays visible). */
export function renderBoardSpec(spec: BoardSpec, sanitizeSvg: (svg: string) => string, opts: { isolate?: (html: string) => string; pictures?: Map<string, string> } = {}): { html: string; parts: number } {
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
      const m = drawMath(spec.math, Boolean(spec.rtl));
      out.push(`<div class="part"${step(++n)}>${sanitizeSvg(m.svg)}</div>`);
      if (m.result) out.push(`<p class="part math"${step(++n)} style="font-weight:700;color:#0b3d91">${esc(m.result)}</p>`);
      if (spec.caption) out.push(`<p class="cap">${esc(spec.caption)}</p>`);
      break;
    }
    case 'svg': {
      const svg = sanitizeSvg(spec.svg);
      const steps = [...svg.matchAll(/\sdata-step\s*=\s*["']?(\d+)/gi)].map((m) => Number(m[1])).filter((s) => s >= 1 && s <= 12);
      if (steps.length) {
        n = Math.max(...steps);
        out.push(svg);
      } else {
        // No parts marked: the whole picture is one part.
        out.push(`<div${step(++n)}>${svg}</div>`);
      }
      if (spec.caption) out.push(`<p class="cap">${esc(spec.caption)}</p>`);
      break;
    }
  }
  if (spec.note) out.push(`<p class="note">${esc(spec.note)}</p>`);
  const html = `<!doctype html><html${spec.rtl ? ' dir="rtl" lang="ar"' : ' lang="en"'}><head><meta charset="utf-8"><meta name="enara-board" content="${n}">` +
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&family=Noto+Naskh+Arabic:wght@500&family=Source+Sans+3:wght@400;600&display=swap">' +
    `${BOARD_STYLE}</head><body><div class="v">${isolate(out.join(''))}</div>${BOARD_SCRIPT}</body></html>`;
  return { html, parts: n };
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. The board tags in the tutor's reply.

export const BOARD_TAG = 'next';

/** The tutor's instruction for this turn: a board being built for the answer, one already on screen, or none. */
export function boardPrompt(state: 'new' | 'shown' | 'none'): string {
  const tag =
    'Board tags: start a spoken sentence with [b:next] when that sentence explains the NEXT part of the drawing on the board (it appears ' +
    'as you start the sentence). Explain the parts in order, one sentence each, at most 6 tags. Only a sentence with [b:next] may say ' +
    '"look at the board" (انظر إلى السبورة). The tags are removed before the student sees or hears anything: never mention them, put ' +
    'nothing else in [b:...], and keep any other tag or hidden line exactly as you were told.';
  if (state === 'new') return `A drawing for your answer is being put on the student's board, built up part by part in the order of your explanation (its steps, rows, items, events or stages). ${tag}`;
  if (state === 'shown') return `The student's board still shows the drawing from before; if you explain more of it, ${tag}`;
  return 'There is no drawing on the board right now: do not tell the student to look at the board.';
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

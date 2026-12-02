#!/usr/bin/env node
/**
 * End-to-end check with Playwright + headless Chromium (no test runner needed).
 *
 *   npm run e2e                 → screenshots + results.json in e2e/out/
 *   npm run e2e -- --quick      → skip the fps measurements
 *
 * Covers: load, the demo on the placeholders, a screenshot per step (Arabic +
 * equation on the board, hand at the pen tip, pointing at x², hand-over zone),
 * both teachers, tiers A/B/C, student stroke + submit, interrupt, a late event,
 * an event-log shape/seq check, KaTeX under Android (Pixel 7) emulation, and
 * fps per tier. Headless Chromium renders WebGL on the CPU (SwiftShader), so
 * the fps numbers are NOT phone numbers.
 */
import { createServer } from 'vite';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'e2e', 'out');
fs.mkdirSync(OUT, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium, devices } = (() => {
  try { return require('playwright'); } catch { return require(path.join(execSync('npm root -g').toString().trim(), 'playwright')); }
})();
const quick = process.argv.includes('--quick');

const results = { checks: [], fps: {}, screenshots: [], notes: [] };
let failed = 0;
const check = (name, ok, detail = '') => {
  results.checks.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const server = await createServer({ root, logLevel: 'error', server: { port: 0 } });
await server.listen();
const BASE = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });

async function openApp(query, ctxOpts = { viewport: { width: 1180, height: 640 } }) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${BASE}?${query}`);
  await page.waitForFunction(() => window.__pathb?.ready === true, null, { timeout: 60000 });
  return { page, ctx, errors };
}
const shot = async (page, name) => {
  const file = path.join(OUT, name);
  await page.screenshot({ path: file });
  results.screenshots.push(name);
  console.log('      screenshot', name);
};
const waitFor = (page, fn, arg, timeout = 90000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });

try {
  // ------------------------------------------------------------------ 1. demo, male teacher, tier A
  {
    const { page, ctx, errors } = await openApp('tier=A&teacher=m');
    const src = await page.evaluate(() => window.__pathb.avatar.source);
    results.teacherSource = src;
    check('app loads the teacher (real Mixamo GLB if converted, else the placeholder)', !!src, src);
    const math = await page.evaluate(() => window.__pathb.math());
    check('maths engine chosen at start-up', !!math.engine, `${math.engine}: ${math.reason}`);
    results.math = math;
    await shot(page, '01_loaded_tier_A_male.png');
    await page.evaluate(() => {
      window.__demo = window.__pathb.playDemo();
      // Head-upright watch for the whole demo: max |pitch| of the head's forward axis.
      const P = window.__pathb;
      window.__headMax = 0;
      window.__headWatch = setInterval(() => {
        const f = new P.THREE.Vector3(0, 0, 1).applyQuaternion(P.avatar.bone('Head').getWorldQuaternion(new P.THREE.Quaternion()));
        window.__headMax = Math.max(window.__headMax, Math.abs(Math.asin(Math.max(-1, Math.min(1, f.y)))) * 180 / Math.PI);
      }, 50);
    });

    // greet
    await waitFor(page, () => window.__pathb.motion.base === 'talking');
    await page.waitForTimeout(800);
    await shot(page, '02_greet_talking.png');

    // APPEAR mode (default): the board writes by itself; the teacher presents, no IK writing, no walking.
    await waitFor(page, () => window.__pathb.board.get('t1')?.state === 'writing');
    const appear = await page.evaluate(() => {
      const P = window.__pathb;
      const p0 = P.avatar.root.position.clone();
      window.__appear = { p0, maxMove: 0, actions: new Set(), maxIk: 0 };
      window.__appearWatch = setInterval(() => {
        const a = window.__appear;
        a.maxMove = Math.max(a.maxMove, P.avatar.root.position.distanceTo(a.p0));
        a.actions.add(P.motion.action);
        a.maxIk = Math.max(a.maxIk, P.motion.ikWeight);
      }, 40);
      return true;
    });
    void appear;
    await waitFor(page, () => window.__pathb.board.get('eq1')?.state === 'writing' && window.__pathb.board.get('eq1').progress > 0.4);
    await shot(page, '03a_appear_mode_presenting.png');
    await waitFor(page, () => window.__pathb.board.get('eq1')?.state !== 'writing');
    const ap = await page.evaluate(() => { clearInterval(window.__appearWatch); const a = window.__appear; return { maxMove: a.maxMove, actions: [...a.actions], maxIk: a.maxIk }; });
    check('appear mode: no walking, no IK writing (teacher presents instead)', ap.maxMove < 0.03 && !ap.actions.includes('writing') && !ap.actions.includes('walking') && ap.actions.includes('presenting'), `root moved ${(ap.maxMove * 100).toFixed(1)} cm, actions ${ap.actions.join('/')}, max IK weight ${ap.maxIk.toFixed(2)}`);
    await waitFor(page, () => window.__pathb.board.get('tb1')?.state === 'done', null, 120000);
    await page.waitForTimeout(200);
    await shot(page, '03b_graph_and_table_drawn.png');

    // pointing at x² (the part's box is computed BEFORE, so the measurement itself is instant)
    await page.evaluate(async () => { const b = await window.__pathb.board.partBox('eq1', 'x^2'); window.__x2 = [b.x + b.w / 2, b.y + b.h / 2]; });
    await waitFor(page, () => window.__pathb.motion.action === 'pointing' && window.__pathb.motion.ikWeight > 0.9);
    const aim = await page.evaluate(() => {
      const P = window.__pathb, V = P.THREE.Vector3;
      const target = P.boardToWorld(window.__x2);
      const hand = P.avatar.bone('RightHand').getWorldPosition(new V());
      const tip = P.avatar.bone('RightHandIndex4').getWorldPosition(new V());
      const d1 = tip.clone().sub(hand).normalize(), d2 = target.clone().sub(tip).normalize();
      return { deg: (Math.acos(Math.min(1, d1.dot(d2))) * 180) / Math.PI, dist: tip.distanceTo(target), look: P.motion.lookTarget };
    });
    check('index finger aims at the x² term', aim.deg < 12, `angle ${aim.deg.toFixed(1)}°, fingertip ${(aim.dist * 100).toFixed(0)} cm from the term`);
    check('head looks at the pointed term', Array.isArray(aim.look), JSON.stringify(aim.look));
    await shot(page, '05_pointing_at_x2.png');

    // back to the student, then thinking
    await waitFor(page, () => window.__pathb.motion.action !== 'pointing' && window.__pathb.motion.lookTarget === 'student');
    await page.waitForTimeout(300);
    await shot(page, '06_look_at_student.png');

    // HAND mode (tier A): the teacher walks to the board and the hand follows the ink.
    await waitFor(page, () => window.__pathb.board.get('s1')?.state === 'writing' && !window.__pathb.board.get('s1').waiting, null, 120000);
    await page.evaluate(() => {
      const P = window.__pathb;
      window.__samples = [];
      window.__sampler = setInterval(() => {
        const pen = P.board.penTip();
        if (pen && pen.elementId === 's1' && Number.isFinite(P.motion.diag.handInk) && P.motion.action === 'writing') {
          // Screen-space distance between the index fingertip and the ink point.
          const tip = P.avatar.bone('RightHandIndex4').getWorldPosition(new P.THREE.Vector3());
          const a = P.worldToScreen(tip), b = P.boardToScreen(pen.uv);
          window.__samples.push({ m: P.motion.diag.handInk, px: Math.hypot(a[0] - b[0], a[1] - b[1]), reach: P.motion.diag.reach });
        }
      }, 40);
    });
    await waitFor(page, () => window.__pathb.board.get('s1')?.progress > 0.45);
    await shot(page, '03c_hand_mode_hand_at_pen_tip.png');
    await waitFor(page, () => window.__pathb.board.get('s1')?.state !== 'writing');
    const samples = await page.evaluate(() => { clearInterval(window.__sampler); return window.__samples; });
    const maxCm = Math.max(...samples.map((x) => x.m)) * 100;
    const maxPx = Math.max(...samples.map((x) => x.px));
    check('hand mode: hand follows the pen tip while writing (IK)', samples.length >= 3 && maxCm < 3, `${samples.length} samples, max fingertip→ink ${maxCm.toFixed(2)} cm, ${maxPx.toFixed(1)} px on screen, max reach ${Math.max(...samples.map((x) => x.reach)).toFixed(2)}`);
    results.handInk = { samples: samples.length, maxCm, maxPx };
    await waitFor(page, () => window.__pathb.board.get('eq1')?.state === 'done' || window.__pathb.board.get('eq1')?.state === 'selected');
    await page.waitForTimeout(200);
    await shot(page, '04_arabic_text_and_equation.png');
    const boardPng = await page.evaluate(() => window.__pathb.board.canvas.toDataURL('image/png'));
    fs.writeFileSync(path.join(OUT, '04b_board_canvas.png'), Buffer.from(boardPng.split(',')[1], 'base64'));
    results.screenshots.push('04b_board_canvas.png');
    const els = await page.evaluate(() => window.__pathb.board.snapshot());
    check('board has "المعادلة" (text) and x^2+3x=10 (math) at [0.3,0.2]', els.some((e) => e.id === 't1' && e.content === 'المعادلة') && els.some((e) => e.id === 'eq1' && e.box.x === 0.3 && e.box.y === 0.2), JSON.stringify(els.map((e) => [e.id, e.kind, e.box.x, e.box.y])));

    await waitFor(page, () => window.__pathb.motion.base === 'thinking');
    const rootX = await page.evaluate(() => window.__pathb.avatar.root.position.x);
    check('after the hand-mode step the teacher stands aside (not in front of the board) while thinking', rootX > 0.8, `root x ${rootX.toFixed(2)} m (board right edge 0.70)`);
    await page.waitForTimeout(900);
    await shot(page, '07_thinking_pose.png');

    // hand-over zone → listening
    await waitFor(page, () => window.__pathb.demoDone === true, null, 120000);
    await page.waitForTimeout(600);
    await shot(page, '08_handover_zone_listening.png');
    const headMax = await page.evaluate(() => { clearInterval(window.__headWatch); return window.__headMax; });
    check('head stays upright during the whole demo (|pitch| ≤ 35°: look ≤ 25° + clip motion)', headMax <= 35, `max ${headMax.toFixed(1)}°`);
    check('demo ends listening, with the hand-over zone active', await page.evaluate(() => window.__pathb.motion.base === 'listening' && !!window.__pathb.board.zoneActive()));

    // student writes in the zone and submits
    const z = await page.evaluate(() => { const b = window.__pathb.board.zoneActive().box; return [window.__pathb.boardToScreen([b.x + 0.08, b.y + 0.2]), window.__pathb.boardToScreen([b.x + 0.25, b.y + 0.3])]; });
    await page.mouse.move(z[0][0], z[0][1]);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(z[0][0] + ((z[1][0] - z[0][0]) * i) / 12, z[0][1] + Math.sin(i / 2) * 12 + ((z[1][1] - z[0][1]) * i) / 12);
    await page.mouse.up();
    await page.click('#submit');
    const thinkingAt = await page.evaluate(() => window.__pathb.motion.base);
    check('student turn end → "thinking" immediately (no server wait)', thinkingAt === 'thinking', thinkingAt);
    await page.waitForTimeout(300);
    await shot(page, '09_student_stroke_submitted.png');
    const outTypes = await page.evaluate(() => window.__pathb.events.out.map((e) => e.type));
    check('student.stroke and student.submit sent', outTypes.includes('student.stroke') && outTypes.includes('student.submit'), outTypes.join(','));
    await waitFor(page, () => window.__pathb.events.in.some((e) => e.text?.startsWith('أحسنت')));
    await waitFor(page, () => !window.__pathb.player.speaking && window.__pathb.motion.base === 'idle', null, 60000);

    // late event → final state, no motion
    await page.evaluate(() => window.__pathb.runTest('late'));
    const late = await page.evaluate(() => window.__pathb.board.list().find((e) => e.id.startsWith('late')));
    check('late event jumps to the final state', late && late.state === 'done' && late.progress === 1);

    // event log shape + seq
    const log = await page.evaluate(() => ({ in: window.__pathb.events.in, out: window.__pathb.events.out }));
    const ENV = ['v', 'seq', 'utt', 'type', 'anchor'];
    const WRITE = [...ENV, 'id', 'kind', 'content', 'at', 'size', 'color', 'est_ms', 'blocking'];
    const SERVER = ['utt.start', 'utt.words', 'utt.end', 'face.frames', 'body.gesture', 'board.write', 'board.draw', 'board.highlight', 'board.erase', 'board.clear', 'avatar.point', 'avatar.goto', 'avatar.look', 'avatar.mood', 'board.handover', 'utt.cancel'];
    const bad = [];
    for (const e of log.in) {
      const k = Object.keys(e);
      if (k.slice(0, 5).join() !== ENV.join() || e.v !== 1 || typeof e.anchor?.word !== 'number' || !SERVER.includes(e.type)) bad.push(e);
      if (e.type === 'board.write' && k.filter((x, i) => !(x === 'mode' && i === k.length - 1)).join() !== WRITE.join()) bad.push(e);
    }
    for (const e of log.out) if (Object.keys(e).slice(0, 5).join() !== ENV.join() || !e.type.startsWith('student.')) bad.push(e);
    check('every event has the document’s envelope/shape (board.write: exact key order, optional trailing mode)', bad.length === 0, `${log.in.length} in, ${log.out.length} out${bad.length ? `, bad: ${JSON.stringify(bad[0])}` : ''}`);
    const seqs = log.in.map((e) => e.seq);
    check('server events arrive in strictly increasing seq order', seqs.every((s, i) => i === 0 || s > seqs[i - 1]), `${seqs[0]}…${seqs.at(-1)}`);
    const outSeq = log.out.map((e) => e.seq);
    check('student events have increasing seq', outSeq.every((s, i) => i === 0 || s > outSeq[i - 1]));
    const demoWrite = log.in.find((e) => e.type === 'board.write' && e.id === 'eq1');
    check('demo board.write matches the document example', JSON.stringify({ ...demoWrite, seq: 42, utt: 'u7' }) === '{"v":1,"seq":42,"utt":"u7","type":"board.write","anchor":{"word":3},"id":"eq1","kind":"math","content":"x^2+3x=10","at":[0.3,0.2],"size":"m","color":"ink","est_ms":2400,"blocking":false}'.replace('"word":3', `"word":${demoWrite.anchor.word}`), JSON.stringify(demoWrite));
    fs.writeFileSync(path.join(OUT, 'event-log.json'), JSON.stringify(log, (k, v) => (k === 'image' ? `${String(v).slice(0, 40)}…` : v), 1));
    const s1 = log.in.find((e) => e.type === 'board.write' && e.id === 's1');
    check('hand-mode step is a board.write with a trailing "mode":"hand"', s1 && Object.keys(s1).at(-1) === 'mode' && s1.mode === 'hand', JSON.stringify(s1));
    const draws = log.in.filter((e) => e.type === 'board.draw').map((e) => e.shape);
    check('board.draw events for the chart and the table', draws.includes('chart') && draws.includes('table'), draws.join(','));
    const types = new Set(log.in.map((e) => e.type));
    results.notes.push(`event types seen in the demo: ${[...types].join(', ')}`);

    // switch teacher keeps the board
    const before = await page.evaluate(() => window.__pathb.board.list().length);
    await page.evaluate(() => window.__pathb.setTeacher('f'));
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => ({ n: window.__pathb.board.list().length, t: window.__pathb.teacher }));
    check('switching to المدرّسة keeps the board state', after.t === 'f' && after.n === before, `${before} → ${after.n} elements`);
    await shot(page, '10_switched_to_female_board_kept.png');
    check('no page errors (male run)', errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close(); // headless pages keep rendering: close them so fps runs are not slowed down
  }

  // ------------------------------------------------------------------ 1b. face visible + tier change keeps the board
  // Capture mode (?capture=1): time only moves when we step it, so the checks are exact.
  {
    const { page, ctx, errors } = await openApp('capture=1&tier=A&teacher=m&camera=face');
    const advanceUntil = (pred, maxFrames = 3000) => page.evaluate(async ({ pred, maxFrames }) => {
      const f = new Function(`return (${pred})`)();
      for (let i = 0; i < maxFrames; i++) {
        if (f()) return i;
        await window.__advance(1000 / 30);
      }
      throw new Error(`condition not met after ${maxFrames} frames: ${pred}`);
    }, { pred: pred.toString(), maxFrames });
    await page.evaluate(() => { window.__pathb.playDemo(); });
    await advanceUntil(() => window.__pathb.player.currentUtt === 'u1' && window.__pathb.player.currentWord >= 4);
    await shot(page, '02b_face_visible_while_talking.png');
    const face = await page.evaluate(() => {
      const P = window.__pathb, V = P.THREE.Vector3;
      const h = P.avatar.bone('Head');
      const f = new V(0, 0, 1).applyQuaternion(h.getWorldQuaternion(new P.THREE.Quaternion()));
      const toCam = P.stage.camera.position.clone().sub(h.getWorldPosition(new V())).normalize();
      return { dot: f.dot(toCam), pitchDeg: (Math.asin(f.y) * 180) / Math.PI };
    });
    check('face turned to the camera/student while talking', face.dot > 0.85 && Math.abs(face.pitchDeg) < 25, `cos ${face.dot.toFixed(2)}, pitch ${face.pitchDeg.toFixed(1)}°`);
    // Tier change mid-write: A → C → B → A. Board, stream position and caption must not change.
    await page.evaluate(() => window.__pathb.setTier('A')); // camera back to full body
    await advanceUntil(() => window.__pathb.board.get('t1')?.state === 'writing' && !window.__pathb.board.get('t1').waiting && window.__pathb.board.get('t1').progress > 0.4);
    const snap = () => page.evaluate(() => ({
      board: JSON.stringify(window.__pathb.board.list().map((e) => [e.id, e.kind, e.state, e.box, e.content, +e.progress.toFixed(4)])),
      utt: window.__pathb.player.currentUtt, word: window.__pathb.player.currentWord, caption: document.querySelector('#caption').innerHTML,
    }));
    const s0 = await snap();
    for (const t of ['C', 'B', 'A']) {
      await page.evaluate((t) => window.__pathb.setTier(t), t);
      const s1 = await snap();
      check(`tier change → ${t} keeps board, stream position and caption`, JSON.stringify(s1) === JSON.stringify(s0), `${JSON.parse(s1.board).length} element(s), utt ${s1.utt} word ${s1.word}`);
      if (t === 'C') { await page.waitForTimeout(300); await shot(page, '02c_tier_changed_to_C_mid_write.png'); }
    }
    const frames = await advanceUntil(() => window.__pathb.board.get('eq1')?.state === 'done');
    check('writing completes after the tier changes (no stall)', true, `${frames} frames later`);
    check('no page errors (face/tier-change run)', errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }

  // ------------------------------------------------------------------ 2. interrupt
  {
    const { page, ctx, errors } = await openApp('tier=B&teacher=m');
    await page.evaluate(() => { window.__pathb.playDemo(); });
    await waitFor(page, () => window.__pathb.player.speaking && window.__pathb.player.currentWord >= 3);
    await page.click('#interrupt');
    check('interrupt: teacher stops talking at once', await page.evaluate(() => window.__pathb.motion.base === 'listening'));
    await waitFor(page, () => window.__pathb.events.in.some((e) => e.type === 'utt.cancel'), null, 5000);
    const st = await page.evaluate(() => ({ speaking: window.__pathb.player.speaking, base: window.__pathb.motion.base, out: window.__pathb.events.out.map((e) => e.type) }));
    check('student.interrupt → utt.cancel → listening', !st.speaking && st.base === 'listening' && st.out.includes('student.interrupt'), JSON.stringify(st));
    await shot(page, '11_interrupt_listening.png');
    await page.click('#doneTalking');
    check('"student done" → thinking instantly', await page.evaluate(() => window.__pathb.motion.base === 'thinking'));
    check('no page errors (interrupt run)', errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }

  // ------------------------------------------------------------------ 3. female teacher demo + tiers
  for (const t of ['A', 'B', 'C']) {
    const { page, ctx, errors } = await openApp(`tier=${t}&teacher=f`);
    await page.evaluate(() => { window.__pathb.playDemo(); });
    await waitFor(page, () => window.__pathb.board.get('eq1')?.progress > 0.5 && !window.__pathb.board.get('eq1').waiting, null, 120000);
    await page.waitForTimeout(100);
    await shot(page, `12_tier_${t}_female_writing.png`);
    const info = await page.evaluate(() => ({ tier: window.__pathb.tier, flat: !document.querySelector('#flat').hidden, png: document.querySelector('#flatTeacher').naturalWidth }));
    check(`tier ${t} applied`, info.tier === t && (t === 'C' ? info.flat && info.png > 0 : !info.flat), JSON.stringify(info));
    await waitFor(page, () => window.__pathb.demoDone === true, null, 150000);
    await page.waitForTimeout(300);
    await shot(page, `13_tier_${t}_female_handover.png`);
    check(`tier ${t}: demo completes, board + zone work`, await page.evaluate(() => !!window.__pathb.board.zoneActive() && window.__pathb.board.list().length >= 4));
    check(`no page errors (tier ${t})`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }

  // ------------------------------------------------------------------ 4. auto tier + Android emulation (KaTeX)
  {
    const { page, ctx, errors } = await openApp('teacher=m', { ...devices['Pixel 7'] });
    await waitFor(page, () => /^auto/.test(window.__pathb.tierWhy), null, 60000);
    const r = await page.evaluate(() => ({ tier: window.__pathb.tier, why: window.__pathb.tierWhy, gpu: window.__pathb.gpu, math: window.__pathb.math() }));
    results.autoTier = r;
    check('auto tier detection runs (GPU string + 2 s probe)', ['A', 'B', 'C'].includes(r.tier), `${r.tier}: ${r.why}`);
    check('KaTeX self-test under Android (Pixel 7) emulation', r.math.engine === 'katex', `${r.math.engine}: ${r.math.reason}`);
    await page.evaluate(() => window.__pathb.runTest('bidi'));
    await waitFor(page, () => window.__pathb.board.get('mix')?.state === 'done', null, 60000);
    await shot(page, '14_android_emulation_mixed_line.png');
    check('no page errors (Android emulation)', errors.length === 0, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }

  // ------------------------------------------------------------------ 5. fps per tier (headless, CPU WebGL)
  if (!quick) {
    for (const t of ['A', 'B', 'C']) {
      const { page } = await openApp(`tier=${t}&teacher=m`, { viewport: { width: 1280, height: 720 } });
      await page.evaluate(() => { window.__pathb.playDemo(); });
      await page.waitForTimeout(2000);
      const f0 = await page.evaluate(() => [window.__pathb.frames(), performance.now()]);
      await page.waitForTimeout(8000);
      const f1 = await page.evaluate(() => [window.__pathb.frames(), performance.now()]);
      const fps = ((f1[0] - f0[0]) * 1000) / (f1[1] - f0[1]);
      results.fps[t] = Math.round(fps * 10) / 10;
      console.log(`      fps tier ${t}: ${results.fps[t]} (1280×720, headless Chromium, SwiftShader CPU rendering, during the demo)`);
      await page.context().close();
    }
  }
} catch (e) {
  check('e2e run finished without exceptions', false, e.stack ?? String(e));
} finally {
  results.passed = results.checks.filter((c) => c.ok).length;
  results.failed = failed;
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close();
  await server.close();
  console.log(`\n${results.passed} passed, ${failed} failed. Output: ${path.relative(process.cwd(), OUT)}/`);
  process.exit(failed ? 1 : 0);
}

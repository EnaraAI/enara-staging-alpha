import '@fontsource/noto-naskh-arabic/400.css';
import '@fontsource/noto-naskh-arabic/700.css';
import '@fontsource/noto-sans/400.css';
import './style.css';
import * as THREE from 'three';
import { Stage, type FrameBox } from './scene/Stage';
import { BOARD, boardToWorld } from './scene/boardMapping';
import { BoardEngine } from './board/BoardEngine';
import { initMath, mathEngineInfo, type MathEngine } from './board/math';
import { MixamoAvatar } from './avatar/MixamoAvatar';
import type { AvatarRenderer, TeacherId } from './avatar/AvatarRenderer';
import { HOME, MixamoMotion } from './motion/MotionEngine';
import { StreamPlayer } from './stream/StreamPlayer';
import { DEMO_SCRIPT, FakeServer, REPLY_AFTER_QUESTION, REPLY_AFTER_SUBMIT } from './stream/FakeServer';
import { makeEvent, type LessonEvent, type StudentEventType } from './stream/types';
import { AutoDowngrade, classifyGpu, decideTier, FpsMeter, gpuName, TIERS, type GpuClass, type Tier } from './tiers/tiers';
import { EventLog } from './ui/log';
import { clock } from './clock';

const params = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

async function main() {
  const snapshot = params.get('snapshot') as TeacherId | null;
  if (snapshot) document.body.classList.add('snapshot');
  await Promise.all([
    document.fonts.load('64px "Noto Naskh Arabic"', 'المعادلة'),
    document.fonts.load('64px "Noto Sans"', 'x²+3x=10'),
  ]);
  await initMath((params.get('math') as MathEngine | null) ?? 'auto');

  const board = new BoardEngine();
  const stage = new Stage($('#gl'), board.canvas, { transparent: !!snapshot });
  const motion = new MixamoMotion(stage.scene, stage.camera);

  // ---------------------------------------------------------------- avatars
  const avatars = new Map<TeacherId, Promise<AvatarRenderer>>();
  const getAvatar = (id: TeacherId) => {
    if (!avatars.has(id)) avatars.set(id, MixamoAvatar.load(id));
    return avatars.get(id)!;
  };
  let teacherId: TeacherId = (params.get('teacher') as TeacherId) === 'f' ? 'f' : 'm';
  if (snapshot) teacherId = snapshot;
  let avatar = await getAvatar(teacherId);
  stage.scene.add(avatar.root);
  motion.attach(avatar);

  if (snapshot) return runSnapshot(stage, avatar, motion);

  // ---------------------------------------------------------------- log + player
  const log = new EventLog($('#log'));
  const out: LessonEvent[] = [];
  let clientSeq = 0;
  let lastUtt = 'u0';
  const caption = $('#caption');
  const player = new StreamPlayer(board, motion, {
    onCaption(words, spoken, utt) {
      if (utt) lastUtt = utt;
      caption.innerHTML = words.map((w, i) => `<span class="w${i < spoken ? ' on' : ''}">${escapeHtml(w)}</span>`).join(' ');
      if (!utt) clock.setTimeout(() => { if (!player.speaking) caption.textContent = ''; }, 1800);
      flatTeacher.classList.toggle('talking', !!utt && player.speaking);
    },
    onLog(dir, ev, note) {
      log.add(dir, ev, note);
    },
    onHandover(active) {
      $('#submit').hidden = !active;
    },
    onUttEnd(utt, cancelled) {
      const w = uttWaiters.get(utt);
      uttWaiters.delete(utt);
      w?.(cancelled);
      if (voiceOn()) speechSynthesis.cancel();
    },
  });
  motion.log = (msg) => log.add('note', null, msg);
  board.onPage = (p) => log.add('note', null, `board: page full → new page ${p + 1}`);
  const uttWaiters = new Map<string, (cancelled: boolean) => void>();
  const server = new FakeServer(
    (ev) => {
      if (ev.type === 'utt.start' && voiceOn()) speak(String(ev.text));
      player.receive(ev);
    },
    (utt) => new Promise((r) => uttWaiters.set(utt, r)),
    () => player.handIdle(),
  );

  /** Student → server events: same envelope, logged (no backend). */
  const sendStudent = (type: StudentEventType, payload: Record<string, unknown>) => {
    const ev = makeEvent(++clientSeq, player.currentUtt ?? lastUtt, type, player.currentWord, payload);
    out.push(ev);
    const shown = typeof payload.image === 'string' ? { ...ev, image: `${(payload.image as string).slice(0, 40)}… (${(payload.image as string).length} chars)` } : ev;
    log.add('out', shown as LessonEvent);
    return ev;
  };
  board.onStudent = (type, payload) => sendStudent(type, payload);

  /** The student's turn ended: think at once, without waiting for the server (latency rule). */
  const studentTurnEnded = (reply: string) => {
    motion.setSpeaking(false);
    motion.setBase('thinking');
    log.add('note', null, 'student turn ended → "thinking" played instantly on the device (no server round-trip)');
    server.reply(reply).then(() => motion.setBase('idle'));
  };

  // ---------------------------------------------------------------- camera
  let camMode = (params.get('camera') as 'full' | 'face' | 'auto') ?? 'full';
  ($('#camera') as HTMLSelectElement).value = camMode;
  let tier: Tier = 'A';
  let firstTier = true;
  const reframe = (snap = false) => {
    const home = avatar?.settings?.home ?? [HOME.x, HOME.z];
    const fullBox: FrameBox = { minX: BOARD.center.x - BOARD.width / 2 - 0.15, maxX: home[0] + 0.55, minY: -0.2, maxY: 2.3, z: 0.3 };
    const upperBox: FrameBox = { ...fullBox, minY: 0.8, maxY: 2.25 };
    const speakingFace = camMode === 'auto' && player.speaking && motion.action === 'none';
    if (camMode === 'face' || speakingFace) {
      const head = avatar.bone('Head');
      const p = head ? head.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(HOME.x, 1.6, HOME.z);
      const [fw, below, above] = avatar.settings?.face ?? [0.32, 0.28, 0.3];
      stage.frame({ minX: p.x - fw, maxX: p.x + fw, minY: p.y - below, maxY: p.y + above, z: p.z }, snap);
    } else stage.frame(TIERS[tier].camera === 'upper' ? upperBox : fullBox, snap);
  };

  // ---------------------------------------------------------------- tiers
  const gl = stage.renderer.getContext();
  const gpu = gpuName(gl);
  const gpuClass: GpuClass = classifyGpu(gpu);
  const fpsMeter = new FpsMeter(2000);
  const downgrade = new AutoDowngrade(3000);
  let tierWhy = 'probing…';
  let manualTier = (params.get('tier') as Tier | null) ?? null;
  let probing = !manualTier;
  const flat = $('#flat');
  const flatTeacher = $<HTMLImageElement>('#flatTeacher');
  const flatBoard = $('#flatBoard');

  const applyTier = (t: Tier, why: string) => {
    tier = t;
    tierWhy = why;
    const s = TIERS[t];
    const dpr = Math.min(window.devicePixelRatio || 1, s.maxPixelRatio);
    stage.setQuality({ shadows: s.shadows, pixelRatio: dpr, env: s.env });
    avatar.setShadows(s.shadows);
    motion.enabled = s.render3d;
    // "hand" mode (the teacher writes) only where it can be seen well: tier A.
    player.handAllowed = t === 'A';
    flat.hidden = s.render3d;
    $('#gl').style.visibility = s.render3d ? 'visible' : 'hidden';
    $('#flatNote').textContent = `Tier C: static teacher image (${why}); the board, captions and events stay fully live.`;
    if (!s.render3d) {
      flatTeacher.src = `./avatars/teacher_${teacherId}.png`;
      flatBoard.appendChild(board.canvas);
    } else if (board.canvas.parentElement) {
      board.canvas.remove();
    }
    ($('#tier') as HTMLSelectElement).value = manualTier ?? 'auto';
    fpsMeter.reset();
    downgrade.grace(performance.now(), 6000);
    // A tier change never touches the board, the stream position or the caption.
    reframe(firstTier);
    firstTier = false;
    log.add('note', null, `tier ${t}: ${why}`);
  };
  applyTier(manualTier ?? 'A', manualTier ? 'manual override' : 'probing (2 s fps test at tier A)');
  // Warm up first (shader compilation can take seconds on software GL and must
  // not count as "slow"): compile, then start the 2 s probe after 3 frames.
  stage.renderer.compile(stage.scene, stage.camera);
  let probeStart = Infinity;
  let probeFrames = 0;

  // ---------------------------------------------------------------- UI
  const setTeacher = async (id: TeacherId) => {
    teacherId = id;
    document.querySelectorAll<HTMLButtonElement>('[data-teacher]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.teacher === id)));
    const next = await getAvatar(id);
    if (next === avatar) return;
    // The board is a separate object: switching the teacher keeps the board state.
    avatar.root.removeFromParent();
    next.setShadows(TIERS[tier].shadows);
    motion.attach(next);
    avatar = next;
    stage.scene.add(avatar.root);
    flatTeacher.src = `./avatars/teacher_${id}.png`;
    log.add('note', null, `teacher → ${id === 'm' ? 'المدرّس' : 'المدرّسة'} (${avatar.source}); board kept`);
  };
  document.querySelectorAll<HTMLButtonElement>('[data-teacher]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.teacher === teacherId));
    b.onclick = () => setTeacher(b.dataset.teacher as TeacherId);
  });
  getAvatar(teacherId === 'm' ? 'f' : 'm'); // preload the other one

  let demoDone = false;
  const playDemo = async () => {
    demoDone = false;
    downgrade.grace(performance.now(), 6000); // never judge fps while the demo is starting
    server.abort();
    board.clear();
    log.clear();
    out.length = 0;
    player.received.length = 0;
    $('#submit').hidden = true;
    const ok = await server.play(DEMO_SCRIPT);
    if (ok) {
      motion.setBase('listening');
      log.add('note', null, 'demo finished → listening (waiting for the student)');
    }
    demoDone = true;
  };
  $('#play').onclick = () => playDemo();
  $('#interrupt').onclick = () => {
    if (!player.speaking) return;
    const utt = player.currentUtt!;
    sendStudent('student.interrupt', {});
    // The device does not wait for the server to stop the mouth: stop + listen now.
    player.interruptLocal();
    if (voiceOn()) speechSynthesis.cancel();
    server.interrupt(utt, player.currentWord);
  };
  $('#doneTalking').onclick = () => studentTurnEnded(REPLY_AFTER_QUESTION);
  $('#submit').onclick = () => {
    if (!board.submitZone()) return;
    $('#submit').hidden = true;
    studentTurnEnded(REPLY_AFTER_SUBMIT);
    clock.setTimeout(() => board.endHandover(), 100);
  };
  ($('#camera') as HTMLSelectElement).onchange = (e) => {
    camMode = (e.target as HTMLSelectElement).value as typeof camMode;
    reframe();
  };
  ($('#tier') as HTMLSelectElement).onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value;
    manualTier = v === 'auto' ? null : (v as Tier);
    probing = false;
    applyTier(manualTier ?? decideTier(gpuClass, fpsMeter.fps || 60), manualTier ? 'manual override' : 'auto');
  };
  ($('#numerals') as HTMLSelectElement).onchange = (e) => {
    board.numerals = (e.target as HTMLSelectElement).value as 'arabic' | 'western';
    log.add('note', null, `numerals → ${board.numerals} (applies to new text)`);
  };
  const voiceOn = () => ($('#voice') as HTMLInputElement).checked && 'speechSynthesis' in window;
  const speak = (text: string) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ar-EG';
    u.rate = 1.05;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  };
  $('#more').onclick = () => ($('#tests').hidden = !$('#tests').hidden);
  let autoN = 0;
  document.querySelectorAll<HTMLButtonElement>('[data-test]').forEach((b) => {
    b.onclick = () => runTest(b.dataset.test!);
  });
  const runTest = (t: string) => {
    const d = server.director;
    const sendAll = (markup: string) => d.direct(markup).events.forEach((ev) => player.receive(ev));
    if (t === 'bidi') sendAll('في هذا السطر نصّ عربي ومعادلة [[write id=mix at=auto text="المعادلة x²+3x=10"]] معًا.');
    if (t === 'auto') sendAll(['أ', 'ب', 'ج', 'د'].map((x) => `[[write id=a${++autoN} at=auto text="عنصر ${x} رقم ${autoN}"]]`).join(' ') + ' تمام.');
    if (t === 'shapes')
      sendAll('انظروا إلى [[draw arrow from=0.30,0.40 to=0.55,0.55]] هذا السهم [[draw circle at=0.10,0.45 size=0.10,0.10]] وهذه الدائرة [[draw rect at=0.12,0.70 size=0.25,0.18]] وهذا المستطيل [[draw underline from=0.30,0.31 to=0.46,0.31 color=red]] أيضًا.');
    if (t === 'late') {
      // An event that arrives after its word was spoken: board jumps to the final state, motion skipped.
      const ev = makeEvent(d.nextSeq(), player.currentUtt ?? 'u-late', 'board.write', 0, {
        id: `late${Date.now() % 1000}`, kind: 'text', content: 'حدث متأخر', at: 'auto', size: 's', color: 'red', est_ms: 1200, blocking: false,
      });
      player.receive(ev);
    }
    if (t === 'clear') sendAll('[[clear]] لقد مسحنا السبورة.');
  };

  // ---------------------------------------------------------------- student input on the board
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const glCanvas = $<HTMLCanvasElement>('#gl');
  const uvFromGl = (e: PointerEvent): [number, number] | null => {
    const r = glCanvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, stage.camera);
    const hit = raycaster.intersectObject(stage.boardMesh)[0];
    return hit?.uv ? [hit.uv.x, 1 - hit.uv.y] : null;
  };
  const uvFromFlat = (e: PointerEvent): [number, number] => {
    const r = board.canvas.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const bindPointer = (el: HTMLElement, toUv: (e: PointerEvent) => [number, number] | null) => {
    el.addEventListener('pointerdown', (e) => {
      const uv = toUv(e);
      if (uv && board.studentPointer('down', uv, e.pointerType)) {
        el.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    });
    el.addEventListener('pointermove', (e) => {
      const uv = toUv(e);
      if (uv) board.studentPointer('move', uv, e.pointerType);
    });
    el.addEventListener('pointerup', (e) => {
      const uv = toUv(e) ?? [0, 0];
      board.studentPointer('up', uv, e.pointerType);
    });
  };
  bindPointer(glCanvas, uvFromGl);
  bindPointer(board.canvas, uvFromFlat);

  window.addEventListener('resize', () => {
    stage.resize();
    reframe(true);
  });

  // ---------------------------------------------------------------- loop
  const hud = $('#hud');
  let last = performance.now();
  let lastBoardUpload = 0;
  let hudT = 0;
  let frames = 0;
  const capture = params.get('capture') === '1';
  const frame = (now: number) => {
    if (!capture) requestAnimationFrame(frame);
    const dtMs = Math.min(100, now - last);
    last = now;
    const dt = dtMs / 1000;
    frames++;
    clock.advance(dtMs);
    player.update(dtMs);
    const boardChanged = board.update(dtMs);
    const s = TIERS[tier];
    if (boardChanged) stage.boardTexture.userData.dirty = true;
    if (stage.boardTexture.userData.dirty && now - lastBoardUpload >= 1000 / s.boardHz - 1) {
      stage.boardTexture.needsUpdate = true;
      stage.boardTexture.userData.dirty = false;
      lastBoardUpload = now;
    }
    motion.update(dt, board.penTip());
    if (s.render3d) {
      if (camMode === 'auto' || camMode === 'face') reframe();
      stage.updateCamera(dt);
      stage.render();
    }
    fpsMeter.tick(now);
    if (probing && ++probeFrames === 3) {
      probeStart = now;
      fpsMeter.reset();
    }
    if (probing && now > probeStart + 2000) {
      probing = false;
      const fps = fpsMeter.fps;
      applyTier(decideTier(gpuClass, fps), `auto: ${fps.toFixed(0)} fps in the 2 s probe, GPU "${gpu}" (${gpuClass})`);
    } else if (!probing && !manualTier) {
      const drop = downgrade.check(now, tier, fpsMeter.fps);
      if (drop) applyTier(drop, `auto-downgrade: ${fpsMeter.fps.toFixed(1)} fps < 80% of the tier target`);
    }
    hudT += dtMs;
    if (hudT > 250) {
      hudT = 0;
      const mi = mathEngineInfo();
      hud.textContent =
        `tier ${tier}${manualTier ? ' (manual)' : probing ? ' (probing)' : ' (auto)'}  fps ${fpsMeter.fps.toFixed(1)}\n` +
        `teacher ${teacherId}: ${avatar.source.length > 40 ? avatar.source.slice(0, 40) + '…' : avatar.source}\n` +
        `state ${motion.base}/${motion.action}  clip ${motion.clipName}\n` +
        `math ${mi.engine}` + (Number.isFinite(motion.diag.handInk) ? `  hand→ink ${(motion.diag.handInk * 100).toFixed(1)} cm` : '');
    }
  };
  if (!capture) requestAnimationFrame(frame);
  else {
    // Deterministic capture: no real-time loop. Each __advance(ms) steps the
    // clock (word clock, board writing, mixer, IK, camera, timers) by exactly
    // ms and renders one frame; then lets pending promise chains settle.
    let virtualNow = (last = 0);
    probing = false;
    Object.assign(window, {
      __advance: async (ms: number) => {
        virtualNow += ms;
        frame(virtualNow);
        for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
      },
    });
  }

  // ---------------------------------------------------------------- test/debug API
  Object.assign(window, {
    __pathb: {
      ready: true,
      get demoDone() { return demoDone; },
      playDemo,
      events: { get in() { return player.received; }, out },
      board,
      motion,
      stage,
      player,
      get tier() { return tier; },
      get tierWhy() { return tierWhy; },
      get gpu() { return gpu; },
      setTier: (t: Tier | 'auto') => { ($('#tier') as HTMLSelectElement).value = t; ($('#tier') as HTMLSelectElement).dispatchEvent(new Event('change')); },
      setTeacher,
      get teacher() { return teacherId; },
      get avatar() { return avatar; },
      fps: () => fpsMeter.fps,
      frames: () => frames,
      math: mathEngineInfo,
      runTest,
      sendStudent,
      /** Board uv → CSS pixel position in the page (for tests that draw like a student). */
      boardToScreen: (uv: [number, number]) => {
        if (!TIERS[tier].render3d) {
          const r = board.canvas.getBoundingClientRect();
          return [r.left + uv[0] * r.width, r.top + uv[1] * r.height];
        }
        const v = boardToWorld(uv).project(stage.camera);
        const r = glCanvas.getBoundingClientRect();
        return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
      },
      /** World position → CSS pixels. */
      worldToScreen: (p: THREE.Vector3) => {
        const v = p.clone().project(stage.camera);
        const r = glCanvas.getBoundingClientRect();
        return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
      },
      boardToWorld,
      THREE,
    },
  });
  if (params.get('autoplay') === '1') playDemo();
}

/** ?snapshot=m|f — just the teacher on a transparent background (scripts/snapshot.mjs → tier-C PNG). */
function runSnapshot(stage: Stage, avatar: AvatarRenderer, motion: MixamoMotion) {
  stage.room.visible = false;
  stage.boardMesh.visible = false;
  stage.setQuality({ shadows: false, pixelRatio: 1, env: true });
  motion.enabled = false; // first: disabling snaps the root to its goal
  avatar.root.position.set(0, 0, 0);
  avatar.root.rotation.y = -0.25;
  const h = avatar.height;
  stage.frame({ minX: -0.5, maxX: 0.5, minY: -0.02, maxY: h + 0.04, z: 0 }, true);
  avatar.update(0.6);
  stage.updateCamera(1);
  Object.assign(window, { __snap: { stage, avatar, THREE } });
  // Render a few frames so textures are decoded/uploaded before the capture.
  let n = 0;
  const tick = () => {
    stage.render();
    if (++n < 20) requestAnimationFrame(tick);
    else Object.assign(window, { __snapshotReady: true });
  };
  requestAnimationFrame(tick);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

main().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('afterbegin', `<pre style="color:#b00;padding:8px">Startup failed: ${escapeHtml(String(e?.stack ?? e))}</pre>`);
});

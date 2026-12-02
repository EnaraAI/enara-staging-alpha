import * as THREE from 'three';
import type { AvatarRenderer, BoneName } from '../avatar/AvatarRenderer';
import { boardToWorld, BOARD, BOARD_NORMAL, type UV } from '../scene/boardMapping';
import type { PenTip } from '../board/BoardEngine';
import { clock } from '../clock';
import { aimBone, applyTwoBone, premultiplyWorld, worldPos } from './ik';

/**
 * The motion engine for the student's device (document, "motion engine").
 * Three sources merged with a fixed priority:
 *   1. board actions (write/point) own the WRITING ARM (right arm, IK);
 *   2. gestures (the talking clips) use the other arm and the torso;
 *   3. the face (mood morphs, lip placeholder) is independent.
 * Look rule: the student while talking, the board while writing, and the
 * student's zone during a hand-over.
 */
export type BaseState = 'idle' | 'listening' | 'thinking' | 'talking';
export type Action = 'none' | 'walking' | 'turning' | 'writing' | 'pointing' | 'presenting';
export type LookTarget = 'student' | 'board' | UV;
export type Mood = 'neutral' | 'happy' | 'thinking';

export interface MotionEngine {
  readonly base: BaseState;
  readonly action: Action;
  enabled: boolean;
  attach(avatar: AvatarRenderer): void;
  setBase(s: BaseState): void;
  setSpeaking(on: boolean): void;
  look(t: LookTarget): void;
  mood(m: Mood): boolean;
  /** Walk/turn to the right spot to write a box, if it is out of reach. */
  approachWrite(firstPen: UV): Promise<void>;
  /** Raise the hand to the first pen point; resolves once the hand is there. */
  beginWrite(firstPen: UV): Promise<void>;
  endWrite(): void;
  point(at: UV, holdMs?: number): Promise<void>;
  /** Appear mode: present a board element while it reveals (no walking), then back to the student. */
  present(at: UV, done: Promise<unknown>): void;
  goto(at: UV | 'home'): Promise<void>;
  /** Cancel actions (interrupt): drop IK, stop walking. */
  cancel(): void;
  update(dt: number, pen: PenTip | null): void;
}

export const HOME = new THREE.Vector3(1.05, 0, 0.55); // just right of the board edge (x = 0.7), facing the student
// Defaults; each character overrides them in config/characters.json.
const WRITE_YAW = -1.3; // ~75° turned towards the board (facing −x, right shoulder to the wall)
const STAND_OFFSET: [number, number] = [0.4, 0.34]; // root relative to the pen tip (x right of it, z out from the wall)
const MAX_REACH = 0.95;
const FADE = 0.35;
const DEG = Math.PI / 180;

export class MixamoMotion implements MotionEngine {
  base: BaseState = 'idle';
  action: Action = 'none';
  private _enabled = true;
  /**
   * false in tier C (no 3D): locomotion/pointing resolve at once, nothing is
   * posed. Switching off mid-action finishes the action instantly, so a tier
   * change never stalls the lesson or the board.
   */
  get enabled(): boolean {
    return this._enabled;
  }
  set enabled(on: boolean) {
    this._enabled = on;
    if (on || !this.avatar) return;
    this.avatar.root.position.copy(this.rootGoal);
    if (this.action === 'walking' || this.action === 'turning') this.action = 'none';
    this.avatar.root.rotation.y = this.yawGoal = this.moveResolve ? this.finalYaw : this.yawGoal;
    this.ikWeight = this.ikGoal;
    const r = this.moveResolve;
    this.moveResolve = null;
    r?.();
  }
  private avatar: AvatarRenderer | null = null;
  private current: THREE.AnimationAction | null = null;
  private currentName = '';
  private speaking = false;
  private talkFlip = false;
  private lookTarget: LookTarget = 'student';
  private lookYaw = 0;
  private lookPitch = 0;
  private moodGoal: Mood = 'neutral';
  private moodWeights = new Map<string, number>();
  private ikWeight = 0;
  private ikGoal = 0;
  private aim: { kind: 'write' | 'point' | 'present'; target: THREE.Vector3 } | null = null;
  private presentToken = 0;
  private rootGoal = HOME.clone();
  private yawGoal = 0;
  private moveResolve: (() => void) | null = null;
  private pointTimer: number | null = null;
  private time = 0;
  /** Diagnostics for tests/HUD. */
  readonly diag = { reach: 0, reachable: true, handInk: NaN, sliding: false };
  readonly marker: THREE.Mesh;
  private studentPos = new THREE.Vector3(0, 1.2, 5);
  log: (msg: string) => void = () => {};

  constructor(scene: THREE.Scene, private camera: THREE.Camera) {
    // A whiteboard marker held in the writing hand (most Mixamo hands cannot do a real pen grip).
    const g = new THREE.CylinderGeometry(0.009, 0.011, 0.13, 10);
    g.translate(0, -0.065, 0); // origin at the tip end → tip at y=0 after rotation below
    this.marker = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x1b2a52, roughness: 0.4 }));
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.0112, 0.0112, 0.03, 10), new THREE.MeshStandardMaterial({ color: 0xf2f2f2 }));
    cap.position.y = -0.11;
    this.marker.add(cap);
    this.marker.visible = false;
    scene.add(this.marker);
  }

  attach(avatar: AvatarRenderer): void {
    const prev = this.avatar;
    this.avatar = avatar;
    this.current = null;
    this.currentName = '';
    if (prev) {
      avatar.root.position.copy(prev.root.position);
      avatar.root.rotation.y = prev.root.rotation.y;
    } else {
      avatar.root.position.copy(this.home);
      this.rootGoal.copy(this.home);
      avatar.root.rotation.y = this.yawToStudent(this.home);
      this.yawGoal = avatar.root.rotation.y;
    }
    avatar.mixer.addEventListener('loop', (e: { action: THREE.AnimationAction }) => {
      if (e.action === this.current && this.currentName.startsWith('talking')) {
        this.talkFlip = !this.talkFlip;
        this.refreshClip();
      }
    });
    this.moodWeights.clear();
    this.animPose.clear();
    this.refreshClip(true);
  }

  setBase(s: BaseState): void {
    if (this.base === s) return;
    this.base = s;
    this.log(`state → ${s}`);
    if (s === 'talking') this.speaking = true;
    this.refreshClip();
  }

  setSpeaking(on: boolean): void {
    this.speaking = on;
    this.refreshClip();
  }

  look(t: LookTarget): void {
    this.lookTarget = t;
  }

  mood(m: Mood): boolean {
    this.moodGoal = m;
    const has = this.moodMorphs(m === 'neutral' ? 'happy' : m).length > 0;
    if (!has) this.log(`mood ${m}: no face morph targets on this model, skipped`);
    return has;
  }

  // ---------------------------------------------------------------- locomotion

  private standFor(pen: UV): THREE.Vector3 {
    const w = boardToWorld(pen);
    const o = this.avatar?.settings?.standOffset ?? STAND_OFFSET;
    return new THREE.Vector3(w.x + o[0], 0, BOARD.center.z + o[1]);
  }

  async approachWrite(firstPen: UV): Promise<void> {
    const spot = this.standFor(firstPen);
    await this.moveTo(spot, this.writeYaw);
  }

  goto(at: UV | 'home'): Promise<void> {
    if (at === 'home') return this.moveTo(this.home, this.yawToStudent(this.home));
    return this.moveTo(this.standFor(at), this.writeYaw);
  }

  /** turn → walk_short (in place, we move the root) → turn. Resolves on arrival. */
  private moveTo(pos: THREE.Vector3, finalYaw: number): Promise<void> {
    const a = this.avatar;
    if (!a) return Promise.resolve();
    if (!this.enabled) {
      a.root.position.copy(pos);
      a.root.rotation.y = this.yawGoal = finalYaw;
      this.rootGoal.copy(pos);
      return Promise.resolve();
    }
    this.moveResolve?.();
    this.rootGoal.copy(pos);
    const dist = Math.hypot(pos.x - a.root.position.x, pos.z - a.root.position.z);
    this.finalYaw = finalYaw;
    if (dist < 0.06) {
      this.yawGoal = finalYaw;
      if (Math.abs(angDiff(finalYaw, a.root.rotation.y)) > 25 * DEG) {
        this.action = 'turning';
        this.refreshClip();
        return new Promise((r) => (this.moveResolve = r));
      }
      // Already there (small yaw differences are absorbed by the idle turn).
      if (this.action === 'walking') this.action = 'none';
      this.refreshClip();
      return Promise.resolve();
    }
    this.yawGoal = Math.atan2(pos.x - a.root.position.x, pos.z - a.root.position.z);
    this.action = 'turning';
    this.log(`goto (${pos.x.toFixed(2)}, ${pos.z.toFixed(2)}): turn → walk_short → turn`);
    this.refreshClip();
    return new Promise((r) => (this.moveResolve = r));
  }
  private finalYaw = 0;

  // Per-character settings (config/characters.json), with defaults.
  private get home(): THREE.Vector3 {
    const h = this.avatar?.settings?.home;
    return h ? new THREE.Vector3(h[0], 0, h[1]) : HOME.clone();
  }
  private get writeYaw(): number {
    return this.avatar?.settings?.writeYaw ?? WRITE_YAW;
  }

  beginWrite(firstPen: UV): Promise<void> {
    this.action = 'writing';
    this.ikGoal = 1;
    this.aim = { kind: 'write', target: boardToWorld(firstPen) };
    this.lookTarget = 'board';
    this.marker.visible = true;
    this.refreshClip();
    if (!this.enabled) return Promise.resolve();
    // The ink starts only when the marker touches the board, so the hand is
    // on the ink from the first letter (afterwards the ink leads).
    return new Promise((resolve) => {
      const t0 = this.time;
      const tick = () => (!this._enabled || this.ikWeight > 0.97 || this.time - t0 > 1.2 || this.action !== 'writing' ? resolve() : clock.setTimeout(tick, 16));
      clock.setTimeout(tick, 16);
    });
  }

  endWrite(): void {
    if (this.action === 'writing') this.action = 'none';
    this.aim = null;
    this.ikGoal = 0;
    this.marker.visible = false;
    if (this.lookTarget === 'board') this.lookTarget = 'student';
    this.refreshClip();
  }

  point(at: UV, holdMs = 1600): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const target = boardToWorld(at);
    this.action = 'pointing';
    this.aim = { kind: 'point', target };
    this.ikGoal = 1;
    this.lookTarget = at;
    this.marker.visible = false;
    // Half-turn towards the board, keep the chest open to the student; if we
    // are standing at the board, step back so the arm can point, not touch.
    if (this.avatar) {
      const p = this.avatar.root.position;
      // Only after hand-writing at the board (appear mode never walks).
      if (p.z < 0.45) this.rootGoal.set(p.x + 0.12, 0, 0.78);
      const toT = Math.atan2(target.x - p.x, target.z - p.z);
      this.yawGoal = lerpAngle(this.yawToStudent(p), toT, 0.45);
    }
    this.refreshClip();
    clock.clearTimeout(this.pointTimer);
    return new Promise((resolve) => {
      this.pointTimer = clock.setTimeout(() => {
        this.pointTimer = null;
        if (this.action === 'pointing') this.action = 'none';
        this.aim = null;
        this.ikGoal = 0;
        this.lookTarget = 'student';
        this.refreshClip();
        // Step aside so the class can see the board again, facing the student.
        void this.goto('home');
        resolve();
      }, holdMs);
    });
  }

  present(at: UV, done: Promise<unknown>): void {
    if (!this.enabled || !this.avatar) return;
    // The writing/pointing arm has priority (merge rule): only present when free.
    if (this.action !== 'none' && this.action !== 'presenting') return;
    const target = boardToWorld(at);
    this.action = 'presenting';
    this.aim = { kind: 'present', target };
    this.ikGoal = 0.55; // blend: the clip's gesture + an arm extended towards the element
    this.lookTarget = 'board'; // follows the reveal (pen tip), else the element
    const p = this.avatar.root.position;
    this.yawGoal = lerpAngle(this.yawToStudent(p), Math.atan2(target.x - p.x, target.z - p.z), 0.35);
    this.marker.visible = false;
    this.refreshClip();
    const token = ++this.presentToken;
    done.finally(() =>
      clock.setTimeout(() => {
        if (token !== this.presentToken || this.action !== 'presenting') return;
        this.action = 'none';
        this.aim = null;
        this.ikGoal = 0;
        this.lookTarget = 'student';
        if (this.avatar) this.yawGoal = this.yawToStudent(this.avatar.root.position);
        this.refreshClip();
      }, 400),
    );
  }

  cancel(): void {
    clock.clearTimeout(this.pointTimer);
    this.pointTimer = null;
    this.aim = null;
    this.ikGoal = 0;
    this.marker.visible = false;
    if (this.avatar) {
      this.rootGoal.copy(this.avatar.root.position);
      this.yawGoal = this.yawToStudent(this.avatar.root.position);
    }
    this.action = 'none';
    this.moveResolve?.();
    this.moveResolve = null;
    this.lookTarget = 'student';
    this.refreshClip();
  }

  // ---------------------------------------------------------------- clips

  private pickClip(): string {
    const a = this.avatar!;
    const has = (n: string) => a.clips.has(n);
    const first = (...ns: string[]) => ns.find(has) ?? [...a.clips.keys()][0] ?? '';
    const talk = this.talkFlip ? first('talking_2', 'talking_1', 'idle') : first('talking_1', 'talking_2', 'idle');
    switch (this.action) {
      case 'walking': return first('walk_short', 'idle');
      case 'turning': {
        const d = angDiff(this.yawGoal, a.root.rotation.y);
        return d > 0 ? first('turn_left', 'walk_short', 'idle') : first('turn_right', 'walk_short', 'idle');
      }
      // Merge rule: while writing/pointing AND talking, the talking clip drives the
      // torso and the free arm, the IK owns the writing arm.
      case 'writing': return this.speaking ? talk : first('writing', 'idle');
      case 'pointing': return this.speaking ? talk : first('pointing', 'idle');
      // Presenting keeps the talking gestures (or idles when silent); IK adds the reach.
      case 'presenting': return this.speaking ? talk : first('idle');
    }
    switch (this.base) {
      case 'listening': return first('idle_listening', 'idle');
      case 'thinking': return first('thinking', 'idle_listening', 'idle');
      case 'talking': return talk;
      default: return first('idle');
    }
  }

  private refreshClip(snap = false): void {
    const a = this.avatar;
    if (!a) return;
    const name = this.pickClip();
    if (!name || name === this.currentName) return;
    const clip = a.clips.get(name)!;
    const next = a.mixer.clipAction(clip);
    next.reset();
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.play();
    if (this.current && !snap) next.crossFadeFrom(this.current, FADE, false);
    else if (this.current) this.current.stop();
    this.current = next;
    this.currentName = name;
  }

  get clipName(): string {
    return this.currentName;
  }

  // ---------------------------------------------------------------- per frame

  update(dt: number, pen: PenTip | null): void {
    const a = this.avatar;
    if (!a || !this.enabled) return;
    this.time += dt;
    this.camera.getWorldPosition(this.studentPos);
    this.updateLocomotion(dt, pen);
    // three.js' PropertyMixer only writes a bone when the animated value CHANGED
    // since the last frame (constant tracks are skipped). Our IK/look layers
    // modify bones after the mixer, so restore last frame's animated pose first,
    // otherwise those layers would accumulate frame after frame.
    for (const [b, q] of this.animPose) b.quaternion.copy(q);
    a.update(dt);
    this.saveAnimPose();
    a.root.updateMatrixWorld(true);
    this.ikWeight += (this.ikGoal - this.ikWeight) * (1 - Math.exp(-dt * 9));
    if (this.ikGoal === 0 && this.ikWeight < 0.01) this.ikWeight = 0;
    this.applyArm(pen);
    this.applyLook(dt, pen);
    this.applyFace(dt);
  }

  private updateLocomotion(dt: number, pen: PenTip | null): void {
    const a = this.avatar!;
    const p = a.root.position;
    // While writing, keep the pen within reach: glide along the board with the ink.
    this.diag.sliding = false;
    if (this.action === 'writing' && pen) {
      const spot = this.standFor(pen.uv);
      if (this.diag.reach > 0.85 || Math.abs(spot.x - p.x) > 0.25) {
        this.rootGoal.copy(spot);
        this.diag.sliding = true;
      }
    }
    const dx = this.rootGoal.x - p.x, dz = this.rootGoal.z - p.z;
    const dist = Math.hypot(dx, dz);
    const yawErr = angDiff(this.yawGoal, a.root.rotation.y);
    if (this.action === 'turning') {
      a.root.rotation.y += clampAbs(yawErr, dt * 3.2);
      if (Math.abs(yawErr) < 0.04) {
        if (dist > 0.06) {
          this.action = 'walking';
          this.refreshClip();
        } else {
          this.action = 'none';
          this.arrive();
        }
      }
      return;
    }
    if (this.action === 'walking') {
      const step = Math.min(dist, dt * 1.0);
      p.x += (dx / dist) * step;
      p.z += (dz / dist) * step;
      this.yawGoal = Math.atan2(dx, dz);
      a.root.rotation.y += clampAbs(angDiff(this.yawGoal, a.root.rotation.y), dt * 4);
      if (dist - step < 0.02) {
        p.x = this.rootGoal.x;
        p.z = this.rootGoal.z;
        this.yawGoal = this.finalYaw;
        this.action = Math.abs(angDiff(this.finalYaw, a.root.rotation.y)) > 0.04 ? 'turning' : 'none';
        if (this.action === 'none') this.arrive();
        this.refreshClip();
      }
      return;
    }
    // Small adjustments (writing glide, yaw corrections) without a clip change.
    if (dist > 0.002) {
      const step = Math.min(dist, dt * 1.0);
      p.x += (dx / dist) * step;
      p.z += (dz / dist) * step;
    }
    // Face the student when nothing else asks otherwise.
    if (this.action === 'none' && !this.moveResolve && this.lookTarget === 'student') this.yawGoal = this.yawToStudent(p);
    a.root.rotation.y += clampAbs(angDiff(this.yawGoal, a.root.rotation.y), dt * 2.5);
  }

  private arrive(): void {
    this.refreshClip();
    const r = this.moveResolve;
    this.moveResolve = null;
    r?.();
  }

  /** Bones that the procedural layers (IK, point, look) modify after the mixer. */
  private animPose = new Map<THREE.Object3D, THREE.Quaternion>();
  private saveAnimPose(): void {
    const names: BoneName[] = ['RightArm', 'RightForeArm', 'RightHand', 'RightHandIndex1', 'Neck', 'Head'];
    for (const n of names) {
      const b = this.bone(n);
      if (!b) continue;
      const q = this.animPose.get(b);
      if (q) q.copy(b.quaternion);
      else this.animPose.set(b, b.quaternion.clone());
    }
  }

  private bone(n: BoneName) {
    return this.avatar!.bone(n);
  }

  private applyArm(pen: PenTip | null): void {
    const upper = this.bone('RightArm'), lower = this.bone('RightForeArm'), hand = this.bone('RightHand');
    const tip = this.bone('RightHandIndex4') ?? this.bone('RightHandIndex3') ?? this.bone('RightHandIndex1');
    this.diag.handInk = NaN;
    if (!upper || !lower || !hand || !tip) return;
    if (this.action === 'writing' && pen) this.aim = { kind: 'write', target: boardToWorld(pen.uv) };
    if (!this.aim || this.ikWeight <= 0.001) {
      this.diag.reach = 0;
      return;
    }
    const S = worldPos(upper);
    const T = this.aim.target.clone();
    const handLen = worldPos(tip).distanceTo(worldPos(hand));
    const root = this.avatar!.root;
    const right = new THREE.Vector3(-1, 0, 0).applyQuaternion(root.quaternion); // character's right
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(root.quaternion);
    // Elbow pole: down, out to the side and a little back.
    const pw = this.avatar!.settings?.elbowPole ?? [1, 0.7, 0.3];
    const pole = new THREE.Vector3(0, -pw[0], 0).addScaledVector(right, pw[1]).addScaledVector(forward, -pw[2]);
    let handDir: THREE.Vector3;
    let wristTarget: THREE.Vector3;
    if (this.aim.kind === 'write') {
      // The finger/marker goes INTO the board at the pen tip, coming from the shoulder side.
      const across = T.clone().sub(S).setZ(0);
      across.y *= 0.5;
      handDir = BOARD_NORMAL.clone().multiplyScalar(-0.85).addScaledVector(across.normalize(), 0.55).normalize();
      wristTarget = T.clone().addScaledVector(handDir, -(handLen + (this.avatar!.settings?.penReach ?? 0)));
    } else if (this.aim.kind === 'present') {
      // Present: arm extended towards the element (open hand, no finger aim).
      handDir = T.clone().sub(S).normalize();
      const armLen = worldPos(lower).distanceTo(S) + worldPos(hand).distanceTo(worldPos(lower));
      wristTarget = S.clone().addScaledVector(handDir, armLen * 0.88);
    } else {
      // Point: aim the arm + index at the target; stop short (or at full stretch).
      handDir = T.clone().sub(S).normalize();
      const armLen = worldPos(lower).distanceTo(S) + worldPos(hand).distanceTo(worldPos(lower));
      // Never push the finger through the board: stop 12 cm short of the target.
      const want = THREE.MathUtils.clamp(S.distanceTo(T) - handLen - 0.12, 0.15, armLen * 0.97);
      wristTarget = S.clone().addScaledVector(handDir, want);
    }
    const i1 = this.bone('RightHandIndex1');
    let sol = applyTwoBone(upper, lower, hand, wristTarget, pole, this.ikWeight, MAX_REACH);
    const i2 = this.bone('RightHandIndex2');
    for (let iter = 0; ; iter++) {
      // Hand + index aim along handDir (straightens a curled index: real clips curl it).
      aimBone(hand, tip, handDir, this.ikWeight);
      if (this.aim.kind === 'present') break; // open palm: fingers keep the clip's pose
      if (i1 && i1 !== tip) aimBone(i1, tip, handDir, this.ikWeight);
      if (i2 && i2 !== tip) aimBone(i2, tip, handDir, this.ikWeight);
      if (this.aim.kind !== 'write') {
        if (iter >= 2) break;
        continue;
      }
      if (iter >= 2 || this.ikWeight < 0.99) break;
      // Real clips curl the fingers, so the tip is not exactly handLen along
      // handDir: move the wrist goal by the residual and solve again.
      const reachPt = T.clone().addScaledVector(handDir, -(this.avatar!.settings?.penReach ?? 0));
      const err = reachPt.sub(worldPos(tip));
      if (err.lengthSq() < 1e-6) break;
      wristTarget.add(err);
      sol = applyTwoBone(upper, lower, hand, wristTarget, pole, 1, MAX_REACH);
    }
    this.diag.reach = sol.reach;
    this.diag.reachable = sol.reachable;
    const tipPos = worldPos(tip);
    if (this.aim.kind === 'write') {
      this.diag.handInk = tipPos.distanceTo(T);
      // The marker sits along the finger, its tip on the ink.
      this.marker.visible = this.ikWeight > 0.5;
      this.marker.position.copy(T).addScaledVector(handDir, -0.004);
      this.marker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), handDir);
    }
  }

  private applyLook(dt: number, pen: PenTip | null): void {
    const a = this.avatar!;
    const neck = this.bone('Neck'), head = this.bone('Head');
    if (!head) return;
    let target: THREE.Vector3;
    const t = this.lookTarget;
    if (t === 'student') target = this.studentPos.clone();
    else if (t === 'board') target = pen ? boardToWorld(pen.uv) : this.aim ? this.aim.target.clone() : boardToWorld([0.5, 0.4]);
    else target = boardToWorld(t);
    const H = worldPos(head);
    const rootQ = a.root.quaternion;
    const d = target.sub(H).applyQuaternion(rootQ.clone().invert());
    let yaw = Math.atan2(d.x, d.z);
    let pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    // Keep the head upright: yaw ±70°, pitch ±25°.
    yaw = THREE.MathUtils.clamp(yaw, -70 * DEG, 70 * DEG);
    pitch = THREE.MathUtils.clamp(pitch, -25 * DEG, 25 * DEG);
    const k = 1 - Math.exp(-dt * 5);
    this.lookYaw += (yaw - this.lookYaw) * k;
    this.lookPitch += (pitch - this.lookPitch) * k;
    const w = this.base === 'thinking' && this.action === 'none' ? 0.25 : 1;
    const apply = (bone: THREE.Object3D | null, f: number) => {
      if (!bone) return;
      const local = new THREE.Quaternion().setFromEuler(new THREE.Euler(-this.lookPitch * f * w, this.lookYaw * f * w, 0, 'YXZ'));
      // Yaw/pitch are expressed in the body frame; conjugate into world space.
      premultiplyWorld(bone, rootQ.clone().multiply(local).multiply(rootQ.clone().invert()));
    };
    apply(neck, 0.4);
    apply(head, 0.6);
    // Keep the head upright whatever the clip does: clamp the final pitch of
    // the face direction (body frame) to ±30°.
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion())).applyQuaternion(rootQ.clone().invert());
    const pitchNow = Math.asin(THREE.MathUtils.clamp(f.y, -1, 1));
    const lim = 30 * DEG;
    if (Math.abs(pitchNow) > lim) {
      const fix = pitchNow - Math.sign(pitchNow) * lim; // positive = looking too far up
      const right = new THREE.Vector3(-f.z, 0, f.x).normalize().applyQuaternion(rootQ); // body-frame horizontal axis ⟂ face
      premultiplyWorld(head, new THREE.Quaternion().setFromAxisAngle(right, -fix));
    }
  }

  private moodMorphs(m: Mood): string[] {
    const names = this.avatar?.morphNames() ?? [];
    // ARKit names (mouthSmileLeft / mouthSmile_L, browDownLeft / browDown_L …) and simple ones.
    const pat = m === 'happy' ? /smile|happy|joy|browInnerUp/i : m === 'thinking' ? /browDown|frown|think|mouthPress/i : /$^/;
    return names.filter((n) => pat.test(n));
  }

  private applyFace(dt: number): void {
    const a = this.avatar!;
    const names = a.morphNames();
    if (!names.length) return;
    const goal = new Map<string, number>();
    for (const n of this.moodMorphs('happy')) goal.set(n, this.moodGoal === 'happy' ? (/brow/i.test(n) ? 0.4 : 0.85) : 0);
    for (const n of this.moodMorphs('thinking')) goal.set(n, this.moodGoal === 'thinking' ? 0.8 : 0);
    const k = 1 - Math.exp(-dt * 6);
    for (const [n, g] of goal) {
      const v = (this.moodWeights.get(n) ?? 0) + (g - (this.moodWeights.get(n) ?? 0)) * k;
      this.moodWeights.set(n, v);
      a.setMorph(n, v);
    }
    // Lip placeholder: a sine wave on the jaw/mouth-open morph while talking.
    const jaw = names.find((n) => /jawOpen|mouthOpen|viseme_aa/i.test(n));
    if (jaw) {
      const t = this.time;
      const open = this.speaking ? Math.max(0, 0.12 + 0.55 * (0.5 + 0.5 * Math.sin(t * 2 * Math.PI * 4.7)) * (0.55 + 0.45 * Math.sin(t * 2 * Math.PI * 1.3))) : 0;
      const prev = this.moodWeights.get(jaw) ?? 0;
      const v = prev + (open - prev) * (1 - Math.exp(-dt * 25));
      this.moodWeights.set(jaw, v);
      a.setMorph(jaw, v);
    }
    // Blinks (ARKit eyeBlinkLeft/Right or eyeBlink_L/R): every 2–5 s, ~150 ms.
    const blinks = names.filter((n) => /eyeBlink|blink/i.test(n));
    if (blinks.length) {
      if (this.time >= this.nextBlinkAt) {
        this.blinkStart = this.time;
        this.nextBlinkAt = this.time + 2 + ((this.blinkN++ * 0.618) % 1) * 3; // deterministic 2–5 s
      }
      const phase = this.time - this.blinkStart;
      const w = phase < 0.15 ? Math.sin((phase / 0.15) * Math.PI) : 0;
      for (const n of blinks) a.setMorph(n, w);
    }
  }
  private nextBlinkAt = 1.5;
  private blinkN = 1;
  private blinkStart = -1;

  private yawToStudent(p: THREE.Vector3): number {
    const s = this.studentPos;
    // Face the class (camera), but never turn the back to the board entirely.
    return THREE.MathUtils.clamp(Math.atan2(s.x - p.x, s.z - p.z), -0.6, 0.35);
  }
}

function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}
function clampAbs(v: number, m: number): number {
  return Math.max(-m, Math.min(m, v));
}
function lerpAngle(a: number, b: number, t: number): number {
  return a + angDiff(b, a) * t;
}

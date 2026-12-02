import * as THREE from 'three';
import type { BoneName, TeacherId } from './AvatarRenderer';

/**
 * A procedural, rigged stand-in teacher. It uses the Mixamo bone names
 * (`mixamorig:Hips` → three.js sanitises the colon away, exactly as GLTFLoader
 * and FBXLoader do for real Mixamo files, giving `mixamorigHips`), so the IK,
 * pointing, look and demo code paths are the same ones the real GLB will use.
 *
 * Body parts are rigid meshes parented to bones (no skinning needed for a
 * mannequin). The rest pose is a T-pose with identity bone rotations; the
 * character faces +z, so its right hand is towards -x.
 */

type V3 = [number, number, number];

interface BoneDef {
  name: BoneName;
  parent: BoneName | null;
  offset: V3; // in parent space, metres for a 1.75 m body
}

const R = -1; // right side is -x
const L = 1;

function arm(side: 'Right' | 'Left', s: number): BoneDef[] {
  const n = (b: string) => `${side}${b}` as BoneName;
  return [
    { name: n('Shoulder'), parent: 'Spine2', offset: [s * 0.06, 0.1, 0] },
    { name: n('Arm'), parent: n('Shoulder'), offset: [s * 0.12, 0, 0] },
    { name: n('ForeArm'), parent: n('Arm'), offset: [s * 0.28, 0, 0] },
    { name: n('Hand'), parent: n('ForeArm'), offset: [s * 0.25, 0, 0] },
    { name: n('HandIndex1'), parent: n('Hand'), offset: [s * 0.085, 0, 0.022] },
    { name: n('HandIndex2'), parent: n('HandIndex1'), offset: [s * 0.04, 0, 0] },
    { name: n('HandIndex3'), parent: n('HandIndex2'), offset: [s * 0.028, 0, 0] },
    { name: n('HandIndex4'), parent: n('HandIndex3'), offset: [s * 0.022, 0, 0] },
  ];
}
function leg(side: 'Right' | 'Left', s: number): BoneDef[] {
  const n = (b: string) => `${side}${b}` as BoneName;
  return [
    { name: n('UpLeg'), parent: 'Hips', offset: [s * 0.09, -0.05, 0] },
    { name: n('Leg'), parent: n('UpLeg'), offset: [0, -0.43, 0] },
    { name: n('Foot'), parent: n('Leg'), offset: [0, -0.42, 0] },
    { name: n('ToeBase'), parent: n('Foot'), offset: [0, -0.06, 0.12] },
  ];
}

const SKELETON: BoneDef[] = [
  { name: 'Hips', parent: null, offset: [0, 0.98, 0] },
  { name: 'Spine', parent: 'Hips', offset: [0, 0.1, 0] },
  { name: 'Spine1', parent: 'Spine', offset: [0, 0.12, 0] },
  { name: 'Spine2', parent: 'Spine1', offset: [0, 0.13, 0] },
  { name: 'Neck', parent: 'Spine2', offset: [0, 0.14, 0] },
  { name: 'Head', parent: 'Neck', offset: [0, 0.09, 0] },
  { name: 'HeadTop_End', parent: 'Head', offset: [0, 0.19, 0] },
  ...arm('Right', R),
  ...arm('Left', L),
  ...leg('Right', R),
  ...leg('Left', L),
];

export const BONE_PREFIX = 'mixamorig'; // "mixamorig:" sanitised by three.js

interface Look {
  height: number;
  skin: number;
  top: number;
  sleeve: number;
  bottom: number;
  shoes: number;
  hair: number;
  female: boolean;
}

const LOOKS: Record<TeacherId, Look> = {
  m: { height: 1.78, skin: 0xc8946b, top: 0x8fb3d9, sleeve: 0x8fb3d9, bottom: 0x3b4048, shoes: 0x2a1d14, hair: 0x1d1612, female: false },
  f: { height: 1.66, skin: 0xd2a07c, top: 0x2f8f8a, sleeve: 0x2f8f8a, bottom: 0x2c3a5c, shoes: 0x3a2418, hair: 0x3b2417, female: true },
};

export interface PlaceholderBuild {
  root: THREE.Group;
  bones: Map<BoneName, THREE.Bone>;
  clips: THREE.AnimationClip[];
  morphMeshes: THREE.Mesh[];
  height: number;
}

export function buildPlaceholder(id: TeacherId): PlaceholderBuild {
  const look = LOOKS[id];
  const k = look.height / 1.75;
  const root = new THREE.Group();
  root.name = `placeholder_${id}`;
  const bones = new Map<BoneName, THREE.Bone>();
  for (const d of SKELETON) {
    const b = new THREE.Bone();
    b.name = `${BONE_PREFIX}${d.name}`;
    b.position.set(d.offset[0] * k, d.offset[1] * k, d.offset[2] * k);
    bones.set(d.name, b);
    (d.parent ? bones.get(d.parent)! : root).add(b);
  }
  const B = (n: BoneName) => bones.get(n)!;

  const mat = (color: number, rough = 0.8) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
  const skin = mat(look.skin, 0.6);
  const top = mat(look.top);
  const sleeve = mat(look.sleeve);
  const bottom = mat(look.bottom);
  const shoes = mat(look.shoes, 0.5);
  const hair = mat(look.hair, 0.9);
  const dark = mat(0x1a1a1a, 0.4);

  /** A capsule from bone `a` towards its child offset, parented to `a`. */
  const limb = (a: BoneName, child: BoneName, radius: number, m: THREE.Material, scale: V3 = [1, 1, 1], startFrac = 0, endFrac = 1) => {
    const off = B(child).position.clone();
    const len = off.length() * (endFrac - startFrac);
    const g = new THREE.CapsuleGeometry(radius * k, Math.max(0.001, len - 2 * radius * k * 0.6), 4, 10);
    const mesh = new THREE.Mesh(g, m);
    const dir = off.clone().normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    mesh.position.copy(off).multiplyScalar((startFrac + endFrac) / 2);
    mesh.scale.set(scale[0], scale[1], scale[2]);
    B(a).add(mesh);
    return mesh;
  };

  // torso and hips
  const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.15 * k, 16, 12), look.female ? top : bottom);
  pelvis.scale.set(1.15, 0.75, 0.8);
  pelvis.position.set(0, 0.03 * k, 0);
  B('Hips').add(pelvis);
  limb('Spine', 'Spine1', 0.115, top, [1.2, 1, 0.78]);
  limb('Spine1', 'Spine2', 0.12, top, [1.28, 1, 0.8]);
  const chest = new THREE.Mesh(new THREE.SphereGeometry(0.15 * k, 18, 12), top);
  chest.scale.set(1.18, 0.8, 0.74);
  chest.position.set(0, 0.07 * k, 0);
  B('Spine2').add(chest);
  limb('Neck', 'Head', 0.045, skin);
  if (!look.female) {
    // collar
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.055 * k, 0.015 * k, 6, 16), mat(0xeef3f8));
    collar.rotation.x = Math.PI / 2;
    collar.position.set(0, 0.01 * k, 0);
    B('Neck').add(collar);
  }

  // head + face (the face looks towards +z)
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.1 * k, 24, 18), skin);
  head.scale.set(0.92, 1.12, 1);
  head.position.set(0, 0.09 * k, 0.01 * k);
  B('Head').add(head);
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.011 * k, 8, 6), dark);
    eye.position.set(sx * 0.033 * k, 0.11 * k, 0.088 * k);
    B('Head').add(eye);
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.02 * k, 8, 6), skin);
    ear.scale.set(0.5, 1, 0.8);
    ear.position.set(sx * 0.092 * k, 0.09 * k, 0.005 * k);
    B('Head').add(ear);
  }
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.012 * k, 0.03 * k, 8), skin);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 0.08 * k, 0.1 * k);
  B('Head').add(nose);

  // Face morphs so mood + the lip placeholder have something to drive.
  const morphMeshes: THREE.Mesh[] = [];
  const mouth = makeMorphBox(0.045 * k, 0.009 * k, 0.012 * k, 0x7a2b2b, (x, y) => [
    // jawOpen: stretch vertically
    [0, y * 3.2, 0],
    // mouthSmile: lift the corners
    [0, 0.012 * k * Math.pow(Math.abs(x) / (0.0225 * k), 2) - 0.002 * k, 0],
  ], ['jawOpen', 'mouthSmile']);
  mouth.position.set(0, 0.045 * k, 0.092 * k);
  B('Head').add(mouth);
  morphMeshes.push(mouth);
  for (const sx of [-1, 1]) {
    const brow = makeMorphBox(0.03 * k, 0.006 * k, 0.008 * k, look.hair, (x, y) => [
      // browDown: lower & tilt inwards (thinking)
      [0, -0.006 * k - sx * x * 0.25, 0],
      // browInnerUp: raise inner end (happy/attentive)
      [0, 0.005 * k + -sx * x * 0.2 + y * 0, 0],
    ], ['browDown', 'browInnerUp']);
    brow.position.set(sx * 0.034 * k, 0.142 * k, 0.088 * k);
    B('Head').add(brow);
    morphMeshes.push(brow);
  }

  // hair: male = short cap; female = cap + long back volume to the shoulders
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.106 * k, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), hair);
  cap.scale.set(0.96, 1.12, 1.04);
  cap.position.set(0, 0.1 * k, 0.0);
  cap.rotation.x = -0.25;
  B('Head').add(cap);
  if (look.female) {
    const back = new THREE.Mesh(new THREE.SphereGeometry(0.11 * k, 18, 14), hair);
    back.scale.set(1.05, 1.55, 0.7);
    back.position.set(0, 0.0, -0.05 * k);
    B('Head').add(back);
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.045 * k, 12, 10), hair);
    bun.position.set(0, 0.17 * k, -0.08 * k);
    B('Head').add(bun);
  }

  // arms
  for (const side of ['Right', 'Left'] as const) {
    const n = (b: string) => `${side}${b}` as BoneName;
    limb(n('Shoulder'), n('Arm'), 0.05, top);
    limb(n('Arm'), n('ForeArm'), 0.045, sleeve);
    limb(n('ForeArm'), n('Hand'), 0.037, sleeve, [1, 1, 1], 0, 0.88);
    const cuff = new THREE.Mesh(new THREE.CapsuleGeometry(0.03 * k, 0.04 * k, 3, 8), skin);
    cuff.rotation.z = Math.PI / 2;
    cuff.position.copy(B(n('Hand')).position).multiplyScalar(0.94);
    B(n('ForeArm')).add(cuff);
    const sx = side === 'Right' ? R : L;
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.085 * k, 0.025 * k, 0.07 * k), skin);
    palm.position.set(sx * 0.045 * k, 0, 0);
    B(n('Hand')).add(palm);
    limb(n('HandIndex1'), n('HandIndex2'), 0.009, skin);
    limb(n('HandIndex2'), n('HandIndex3'), 0.0085, skin);
    limb(n('HandIndex3'), n('HandIndex4'), 0.008, skin);
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.01 * k, 0.035 * k, 3, 6), skin);
    thumb.rotation.set(Math.PI / 2, 0, sx * 0.6);
    thumb.position.set(sx * 0.035 * k, 0, 0.045 * k);
    B(n('Hand')).add(thumb);
  }

  // legs (+ a long skirt for the female teacher)
  for (const side of ['Right', 'Left'] as const) {
    const n = (b: string) => `${side}${b}` as BoneName;
    limb(n('UpLeg'), n('Leg'), 0.075, bottom);
    limb(n('Leg'), n('Foot'), 0.055, bottom);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.095 * k, 0.07 * k, 0.24 * k), shoes);
    shoe.position.set(0, -0.035 * k, 0.06 * k);
    B(n('Foot')).add(shoe);
  }
  if (look.female) {
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.17 * k, 0.29 * k, 0.78 * k, 20, 1, true), bottom);
    skirt.position.set(0, -0.37 * k, 0.01 * k);
    (skirt.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    B('Hips').add(skirt);
  } else {
    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.155 * k, 0.155 * k, 0.04 * k, 18), mat(0x241a12, 0.5));
    belt.scale.set(1.12, 1, 0.82);
    belt.position.set(0, 0.07 * k, 0);
    B('Hips').add(belt);
  }

  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });

  const clips = buildPlaceholderClips(bones, k);
  return { root, bones, clips, morphMeshes, height: look.height };
}

/** A small box mesh with two named morph targets computed from its rest vertices. */
function makeMorphBox(
  w: number, h: number, d: number, color: number,
  delta: (x: number, y: number) => [V3, V3],
  names: [string, string],
): THREE.Mesh {
  const g = new THREE.BoxGeometry(w, h, d, 8, 2, 1);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const a = new Float32Array(pos.count * 3);
  const b = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const [da, db] = delta(x, y);
    a.set([x + da[0], y + da[1], z + da[2]], i * 3);
    b.set([x + db[0], y + db[1], z + db[2]], i * 3);
  }
  const ma = new THREE.Float32BufferAttribute(a, 3); ma.name = names[0];
  const mb = new THREE.Float32BufferAttribute(b, 3); mb.name = names[1];
  g.morphAttributes.position = [ma, mb];
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: 0.6 }));
  m.updateMorphTargets();
  return m;
}

// ---------------------------------------------------------------------------
// Procedural clips. Poses are written as body-frame DIRECTIONS for each limb
// segment (character faces +z, right = -x, up = +y) and converted to local
// quaternions. Real Mixamo clips replace all of this once the GLB exists.
// ---------------------------------------------------------------------------

interface Pose {
  hips?: V3; // position offset (m)
  hipsRot?: V3; // euler deg
  spine?: V3; chest?: V3; neck?: V3; head?: V3; // euler deg (x = pitch down, y = yaw left, z = roll)
  rArm?: V3; rFore?: V3; rHand?: V3;
  lArm?: V3; lFore?: V3; lHand?: V3;
  rThigh?: V3; rShin?: V3; lThigh?: V3; lShin?: V3;
}

const DEG = Math.PI / 180;
const REST_R = new THREE.Vector3(-1, 0, 0);
const REST_L = new THREE.Vector3(1, 0, 0);
const REST_DOWN = new THREE.Vector3(0, -1, 0);

const RELAXED: Pose = {
  rArm: [-0.2, -0.97, 0.04], rFore: [-0.08, -0.93, 0.36], rHand: [-0.05, -0.9, 0.42],
  lArm: [0.2, -0.97, 0.04], lFore: [0.08, -0.93, 0.36], lHand: [0.05, -0.9, 0.42],
  rThigh: [0, -1, 0.02], rShin: [0, -1, -0.01], lThigh: [0, -1, 0.02], lShin: [0, -1, -0.01],
};

function chainQuats(rest: THREE.Vector3, dirs: (V3 | undefined)[]): THREE.Quaternion[] {
  const out: THREE.Quaternion[] = [];
  const acc = new THREE.Quaternion();
  for (const d of dirs) {
    const world = d
      ? new THREE.Quaternion().setFromUnitVectors(rest, new THREE.Vector3(...d).normalize())
      : acc.clone();
    const local = acc.clone().invert().multiply(world);
    out.push(local);
    acc.copy(world);
  }
  return out;
}

function eq(e?: V3): THREE.Quaternion {
  const v = e ?? [0, 0, 0];
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(v[0] * DEG, v[1] * DEG, v[2] * DEG, 'YXZ'));
}

function poseToLocal(p0: Pose): Map<BoneName, THREE.Quaternion> {
  const p: Pose = { ...RELAXED, ...p0 };
  const m = new Map<BoneName, THREE.Quaternion>();
  m.set('Hips', eq(p.hipsRot));
  m.set('Spine', eq(p.spine));
  m.set('Spine1', eq(p.spine));
  m.set('Spine2', eq(p.chest));
  m.set('Neck', eq(p.neck));
  m.set('Head', eq(p.head));
  const [ra, rf, rh] = chainQuats(REST_R, [p.rArm, p.rFore, p.rHand]);
  m.set('RightArm', ra); m.set('RightForeArm', rf); m.set('RightHand', rh);
  const [la, lf, lh] = chainQuats(REST_L, [p.lArm, p.lFore, p.lHand]);
  m.set('LeftArm', la); m.set('LeftForeArm', lf); m.set('LeftHand', lh);
  const [rt, rs] = chainQuats(REST_DOWN, [p.rThigh, p.rShin]);
  m.set('RightUpLeg', rt); m.set('RightLeg', rs);
  const [lt, ls] = chainQuats(REST_DOWN, [p.lThigh, p.lShin]);
  m.set('LeftUpLeg', lt); m.set('LeftLeg', ls);
  return m;
}

function makeClip(name: string, keys: { t: number; p: Pose }[], bones: Map<BoneName, THREE.Bone>, k: number): THREE.AnimationClip {
  const locals = keys.map((key) => poseToLocal(key.p));
  const times = keys.map((key) => key.t);
  const tracks: THREE.KeyframeTrack[] = [];
  for (const bn of locals[0].keys()) {
    const bone = bones.get(bn);
    if (!bone) continue;
    const values: number[] = [];
    let prev: THREE.Quaternion | null = null;
    for (const l of locals) {
      const q = l.get(bn)!.clone();
      if (prev && prev.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w); // keep shortest path
      values.push(q.x, q.y, q.z, q.w);
      prev = q;
    }
    tracks.push(new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, times, values));
  }
  const hips = bones.get('Hips')!;
  const hp: number[] = [];
  for (const key of keys) {
    const o = key.p.hips ?? [0, 0, 0];
    hp.push(hips.position.x + o[0] * k, hips.position.y + o[1] * k, hips.position.z + o[2] * k);
  }
  tracks.push(new THREE.VectorKeyframeTrack(`${hips.name}.position`, times, hp));
  return new THREE.AnimationClip(name, keys[keys.length - 1].t, tracks);
}

function buildPlaceholderClips(bones: Map<BoneName, THREE.Bone>, k: number): THREE.AnimationClip[] {
  const C = (name: string, keys: { t: number; p: Pose }[]) => makeClip(name, keys, bones, k);
  const clips: THREE.AnimationClip[] = [];

  clips.push(C('idle', [
    { t: 0, p: { chest: [0, 0, 0], head: [2, 0, 0], hips: [0, 0, 0] } },
    { t: 2, p: { chest: [-1.5, 0, 0.8], head: [1, -3, 1], hips: [0.008, -0.004, 0], rFore: [-0.1, -0.9, 0.4] } },
    { t: 4, p: { chest: [0, 0, 0], head: [2, 0, 0], hips: [0, 0, 0] } },
  ]));

  const clasp: Pose = {
    rArm: [-0.12, -0.9, 0.3], rFore: [0.6, -0.2, 0.78], rHand: [0.75, -0.1, 0.65],
    lArm: [0.12, -0.9, 0.3], lFore: [-0.6, -0.2, 0.78], lHand: [-0.75, -0.1, 0.65],
  };
  clips.push(C('idle_listening', [
    { t: 0, p: { ...clasp, head: [4, 0, 6], neck: [2, 0, 0] } },
    { t: 1.6, p: { ...clasp, head: [8, -4, 7], neck: [3, 0, 0], chest: [-1, 0, 0] } },
    { t: 3.2, p: { ...clasp, head: [3, 2, 5], neck: [1, 0, 0] } },
    { t: 4.0, p: { ...clasp, head: [4, 0, 6], neck: [2, 0, 0] } },
  ]));

  const think: Pose = {
    rArm: [-0.12, -0.55, 0.83], rFore: [0.35, 0.92, 0.12], rHand: [0.3, 0.9, 0.3],
    lArm: [0.12, -0.92, 0.36], lFore: [-0.82, 0.05, 0.57], lHand: [-0.9, 0.1, 0.4],
  };
  clips.push(C('thinking', [
    { t: 0, p: { ...think, head: [-8, -12, -6], neck: [-3, -4, 0] } },
    { t: 1.5, p: { ...think, head: [-10, -16, -8], neck: [-3, -5, 0], chest: [-1, 0, 0] } },
    { t: 3, p: { ...think, head: [-8, -12, -6], neck: [-3, -4, 0] } },
  ]));

  clips.push(C('talking_1', [
    { t: 0, p: { lArm: [0.38, -0.86, 0.34], lFore: [0.3, -0.1, 0.95], lHand: [0.5, 0.1, 0.86], head: [3, 0, 0], chest: [0, 3, 0] } },
    { t: 0.7, p: { lArm: [0.45, -0.8, 0.4], lFore: [0.55, 0.15, 0.82], lHand: [0.7, 0.3, 0.65], head: [-2, 4, 2], chest: [0, 5, 0], rFore: [-0.15, -0.8, 0.55] } },
    { t: 1.5, p: { lArm: [0.32, -0.88, 0.35], lFore: [0.2, -0.2, 0.95], lHand: [0.3, 0, 0.95], head: [5, -2, 0], chest: [0, 1, 0] } },
    { t: 2.3, p: { lArm: [0.42, -0.82, 0.38], lFore: [0.45, 0.05, 0.89], lHand: [0.65, 0.2, 0.7], head: [0, 3, -2], chest: [0, 4, 0], rFore: [-0.2, -0.75, 0.6] } },
    { t: 3, p: { lArm: [0.38, -0.86, 0.34], lFore: [0.3, -0.1, 0.95], lHand: [0.5, 0.1, 0.86], head: [3, 0, 0], chest: [0, 3, 0] } },
  ]));
  clips.push(C('talking_2', [
    { t: 0, p: { rArm: [-0.3, -0.88, 0.35], rFore: [-0.35, -0.05, 0.93], lArm: [0.3, -0.88, 0.35], lFore: [0.35, -0.05, 0.93], head: [2, 0, 0] } },
    { t: 0.9, p: { rArm: [-0.4, -0.82, 0.4], rFore: [-0.65, 0.2, 0.73], lArm: [0.4, -0.82, 0.4], lFore: [0.65, 0.2, 0.73], head: [-3, 0, 0], chest: [-2, 0, 0] } },
    { t: 1.8, p: { rArm: [-0.28, -0.9, 0.33], rFore: [-0.3, -0.1, 0.95], lArm: [0.28, -0.9, 0.33], lFore: [0.3, -0.1, 0.95], head: [6, 2, 0] } },
    { t: 2.7, p: { rArm: [-0.36, -0.85, 0.38], rFore: [-0.5, 0.1, 0.86], lArm: [0.36, -0.85, 0.38], lFore: [0.5, 0.1, 0.86], head: [0, -3, 2] } },
    { t: 3.4, p: { rArm: [-0.3, -0.88, 0.35], rFore: [-0.35, -0.05, 0.93], lArm: [0.3, -0.88, 0.35], lFore: [0.35, -0.05, 0.93], head: [2, 0, 0] } },
  ]));

  const pointP: Pose = { rArm: [-0.9, 0.25, 0.35], rFore: [-0.92, 0.3, 0.25], rHand: [-0.92, 0.3, 0.25], chest: [0, -6, 0] };
  clips.push(C('pointing', [
    { t: 0, p: pointP },
    { t: 1, p: { ...pointP, chest: [0, -7, 0], head: [0, -10, 0] } },
    { t: 2, p: pointP },
  ]));

  const writeP: Pose = { rArm: [-0.55, 0.1, 0.83], rFore: [-0.4, 0.6, 0.7], rHand: [-0.3, 0.5, 0.8], lArm: [0.18, -0.95, 0.15], lFore: [0.1, -0.85, 0.5] };
  clips.push(C('writing', [
    { t: 0, p: { ...writeP, head: [5, 0, 0] } },
    { t: 1, p: { ...writeP, head: [6, -2, 0], hips: [0.01, 0, 0], chest: [1, 1, 0] } },
    { t: 2, p: { ...writeP, head: [5, 0, 0] } },
  ]));

  const step = (lift: 'r' | 'l'): Pose => lift === 'r'
    ? { rThigh: [0, -0.92, 0.38], rShin: [0, -0.9, -0.42], hips: [0, 0.01, 0] }
    : { lThigh: [0, -0.92, 0.38], lShin: [0, -0.9, -0.42], hips: [0, 0.01, 0] };
  clips.push(C('turn_left', [
    { t: 0, p: {} }, { t: 0.2, p: step('l') }, { t: 0.4, p: {} }, { t: 0.6, p: step('r') }, { t: 0.8, p: {} },
  ]));
  clips.push(C('turn_right', [
    { t: 0, p: {} }, { t: 0.2, p: step('r') }, { t: 0.4, p: {} }, { t: 0.6, p: step('l') }, { t: 0.8, p: {} },
  ]));

  const walk = (ph: 0 | 1 | 2 | 3): Pose => {
    const s = ph === 0 ? 1 : ph === 2 ? -1 : 0;
    const up = ph === 1 || ph === 3 ? 0.015 : -0.005;
    return {
      hips: [0, up, 0],
      rThigh: [0, -0.96, 0.28 * s], rShin: [0, -0.95, s > 0 ? -0.05 : ph === 3 ? -0.5 : -0.2],
      lThigh: [0, -0.96, -0.28 * s], lShin: [0, -0.95, s < 0 ? -0.05 : ph === 1 ? -0.5 : -0.2],
      rArm: [-0.2, -0.96, -0.2 * s], lArm: [0.2, -0.96, 0.2 * s],
      chest: [0, 4 * s, 0],
    };
  };
  clips.push(C('walk_short', [
    { t: 0, p: walk(0) }, { t: 0.25, p: walk(1) }, { t: 0.5, p: walk(2) }, { t: 0.75, p: walk(3) }, { t: 1.0, p: walk(0) },
  ]));
  return clips;
}

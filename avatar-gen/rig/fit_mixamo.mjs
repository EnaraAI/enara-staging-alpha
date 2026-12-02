#!/usr/bin/env node
/**
 * Make a Blender-rigged GLB play Mixamo clips directly (convert.mjs copies clip rotations by bone name).
 *
 *   node fit_mixamo.mjs rigged.glb anims.glb out.glb
 *
 * A glTF clip sets each bone's LOCAL rotation to the Mixamo value, so our bones need Mixamo's rest
 * frames. For every bone b we keep our joint position J_b and set its rest world rotation to
 *   R'_b = C_b^-1 * R_b      (R_b: Mixamo rest world rotation from anims.glb)
 * where C_b is the small swing that turns our bone direction (joint -> main child) onto Mixamo's,
 * for the bones whose joints come straight from MediaPipe (arms, legs). Spine, neck, head, clavicles,
 * feet and fingers are placed by proportion, so their direction says nothing about posture: C_b = I.
 * At Mixamo's rest pose our bone is then deformed by exactly C_b (our T-pose -> Mixamo's T-pose),
 * and in any clip frame it rotates like the Mixamo bone. Leaf bones copy Mixamo's local rotation.
 * The skeleton root gets scale k = our hips height / Mixamo hips height, so the clips' Hips
 * translation (Mixamo metres) lands at our hips height. Inverse bind matrices are recomputed, the
 * skinned mesh is moved to the scene root with an identity transform (rest shape unchanged).
 */
import { NodeIO } from '@gltf-transform/core';
import * as THREE from 'three';

const [inp, animsPath, out] = process.argv.slice(2);
const io = new NodeIO();
const doc = await io.read(inp);
const root = doc.getRoot();
const skin = root.listSkins()[0];
const key = (n) => n.getName().replace(/^mixamorig\d*:/, '');
const joints = skin.listJoints();
const ours = new Map(joints.map((j) => [key(j), j]));
const wpos = (n) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(n.getWorldMatrix()));

const mdoc = await io.read(animsPath);
const mix = new Map(mdoc.getRoot().listNodes().map((n) => [key(n), n]));
const mixWorldRot = (n) => {
  const q = new THREE.Quaternion();
  for (let p = n; p; p = p.getParentNode()) q.premultiply(new THREE.Quaternion().fromArray(p.getRotation()));
  return q;
};
const mixHipsY = mix.get('Hips').getTranslation()[1];

const PRIMARY = { Hips: 'Spine', Spine: 'Spine1', Spine1: 'Spine2', Spine2: 'Neck', Neck: 'Head', Head: 'HeadTop_End' };
for (const S of ['Left', 'Right']) {
  const a = ['Shoulder', 'Arm', 'ForeArm', 'Hand', 'HandIndex1', 'HandIndex2', 'HandIndex3', 'HandIndex4'];
  for (let i = 0; i < a.length - 1; i++) PRIMARY[S + a[i]] = S + a[i + 1];
  const l = ['UpLeg', 'Leg', 'Foot', 'ToeBase', 'Toe_End'];
  for (let i = 0; i < l.length - 1; i++) PRIMARY[S + l[i]] = S + l[i + 1];
}

const SWING = /^(Left|Right)(Arm|ForeArm|UpLeg|Leg)$/;
const J = Object.fromEntries([...ours].map(([k, n]) => [k, wpos(n)]));
const hips = ours.get('Hips');
let arm = hips.getParentNode();
const scene = root.listScenes()[0];
if (!arm) {
  arm = doc.createNode('Armature');
  scene.removeChild(hips);
  arm.addChild(hips);
  scene.addChild(arm);
}
const k = J.Hips.y / mixHipsY;
arm.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([k, k, k]);

const report = {};
const Rnew = {};
const G = new Map();
G.set(arm, new THREE.Matrix4().makeScale(k, k, k));
const visit = (node) => {
  const name = key(node);
  const m = mix.get(name);
  let R;
  if (m && SWING.test(name) && ours.has(PRIMARY[name]) && mix.has(PRIMARY[name])) {
    const dOur = J[PRIMARY[name]].clone().sub(J[name]).normalize();
    const dMix = wpos(mix.get(PRIMARY[name])).sub(wpos(m)).normalize();
    const C = new THREE.Quaternion().setFromUnitVectors(dOur, dMix);
    R = C.clone().invert().multiply(mixWorldRot(m));
    report[name] = +THREE.MathUtils.radToDeg(dOur.angleTo(dMix)).toFixed(1);
  } else if (m && PRIMARY[name]) {
    R = mixWorldRot(m);
  } else if (m) {
    const parentR = Rnew[key(node.getParentNode())] ?? new THREE.Quaternion();
    R = parentR.clone().multiply(new THREE.Quaternion().fromArray(m.getRotation()));
  } else {
    R = new THREE.Quaternion();
    report[name] = 'not in Mixamo rig';
  }
  Rnew[name] = R;
  const Gw = new THREE.Matrix4().compose(J[name], R, new THREE.Vector3(k, k, k));
  const local = G.get(node.getParentNode()).clone().invert().multiply(Gw);
  const t = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  local.decompose(t, q, sc);
  node.setTranslation(t.toArray()).setRotation(q.normalize().toArray()).setScale([1, 1, 1]);
  G.set(node, Gw);
  for (const c of node.listChildren()) if (ours.has(key(c))) visit(c);
};
visit(hips);

const ibm = new Float32Array(joints.length * 16);
joints.forEach((j, i) => ibm.set(G.get(j).clone().invert().toArray(), i * 16));
skin.getInverseBindMatrices().setArray(ibm);
skin.setSkeleton(arm);

for (const n of root.listNodes()) {
  if (n.getSkin() && n.getParentNode()) {
    n.getParentNode().removeChild(n);
    scene.addChild(n);
  }
  if (n.getSkin()) n.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
}
for (const a of root.listAnimations()) a.dispose();
await io.write(out, doc);
console.log(JSON.stringify({ hips_scale_k: +k.toFixed(4), swing_deg_to_mixamo_rest: report }));

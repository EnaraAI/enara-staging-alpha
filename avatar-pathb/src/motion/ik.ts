import * as THREE from 'three';

/**
 * Analytic two-bone IK (shoulder → elbow → wrist) with an elbow pole, done in
 * world space so it does not care how a rig's bone axes are oriented (Mixamo
 * rigs and the placeholder differ). Applied AFTER the animation mixer each
 * frame, blended by a weight.
 */

export interface TwoBoneSolution {
  elbow: THREE.Vector3;
  wrist: THREE.Vector3;
  /** |target − shoulder| / (upper + lower). > 1 means out of reach. */
  reach: number;
  /** The target was reachable within `maxReach` of the full arm length. */
  reachable: boolean;
}

/** Pure solver (unit-tested). Bone lengths are taken from the current pose. */
export function solveTwoBone(
  shoulder: THREE.Vector3,
  elbow: THREE.Vector3,
  wrist: THREE.Vector3,
  target: THREE.Vector3,
  pole: THREE.Vector3,
  maxReach = 0.95,
): TwoBoneSolution {
  const a = elbow.distanceTo(shoulder);
  const b = wrist.distanceTo(elbow);
  const toT = target.clone().sub(shoulder);
  const dist = toT.length();
  const reach = dist / (a + b);
  const dir = dist > 1e-6 ? toT.divideScalar(dist) : new THREE.Vector3(0, -1, 0);
  // Keep a hair of bend so the elbow never locks/flips.
  const d = THREE.MathUtils.clamp(dist, Math.abs(a - b) + 1e-4, (a + b) * 0.9999);
  const cosA = THREE.MathUtils.clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  // Bend plane: contains dir and the pole direction.
  const bend = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir)));
  if (bend.lengthSq() < 1e-8) bend.set(0, -1, 0).sub(dir.clone().multiplyScalar(-dir.y));
  bend.normalize();
  const e = shoulder.clone().addScaledVector(dir, a * cosA).addScaledVector(bend, a * sinA);
  const w = shoulder.clone().addScaledVector(dir, d);
  return { elbow: e, wrist: w, reach, reachable: reach <= maxReach };
}

const _q = new THREE.Quaternion();
const _pq = new THREE.Quaternion();
const _wq = new THREE.Quaternion();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/** Rotate `bone` (in world space) by the minimal rotation taking direction `from` to `to`, blended by weight. */
export function rotateBoneWorld(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, weight = 1): void {
  if (from.lengthSq() < 1e-10 || to.lengthSq() < 1e-10) return;
  _q.setFromUnitVectors(_v1.copy(from).normalize(), _v2.copy(to).normalize());
  if (weight < 1) _q.slerp(new THREE.Quaternion(), 1 - weight);
  bone.getWorldQuaternion(_wq);
  bone.parent!.getWorldQuaternion(_pq);
  // local' = parent⁻¹ · delta · world
  bone.quaternion.copy(_pq.invert().multiply(_q).multiply(_wq));
  bone.updateMatrixWorld(true);
}

/** Apply a world-space rotation `q` to a bone (local' = parent⁻¹ · q · world). */
export function premultiplyWorld(bone: THREE.Object3D, q: THREE.Quaternion): void {
  bone.getWorldQuaternion(_wq);
  bone.parent!.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(q).multiply(_wq));
  bone.updateMatrixWorld(true);
}

export function worldPos(o: THREE.Object3D, out = new THREE.Vector3()): THREE.Vector3 {
  return o.getWorldPosition(out);
}

/** Apply a two-bone solve to real bones. Returns the solution (for reach checks). */
export function applyTwoBone(
  upper: THREE.Object3D,
  lower: THREE.Object3D,
  end: THREE.Object3D,
  target: THREE.Vector3,
  pole: THREE.Vector3,
  weight: number,
  maxReach = 0.95,
): TwoBoneSolution {
  const S = worldPos(upper), E = worldPos(lower), W = worldPos(end);
  const sol = solveTwoBone(S, E, W, target, pole, maxReach);
  if (weight <= 0) return sol;
  rotateBoneWorld(upper, E.clone().sub(S), sol.elbow.clone().sub(S), weight);
  const E2 = worldPos(lower), W2 = worldPos(end);
  // After blending the upper bone the elbow may not be exactly at sol.elbow:
  // aim the forearm at the blended wrist goal.
  const wristGoal = W.clone().lerp(sol.wrist, weight);
  rotateBoneWorld(lower, W2.clone().sub(E2), wristGoal.sub(E2), 1);
  return sol;
}

/** Aim a bone so that the direction to `tip` (a descendant) points along `dir`. */
export function aimBone(bone: THREE.Object3D, tip: THREE.Object3D, dir: THREE.Vector3, weight = 1): void {
  const b = worldPos(bone), t = worldPos(tip);
  rotateBoneWorld(bone, t.sub(b), dir, weight);
}

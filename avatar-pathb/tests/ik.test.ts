import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyTwoBone, solveTwoBone } from '../src/motion/ik';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
// A straight arm along -x: upper 0.28 m, fore 0.25 m (the placeholder's proportions).
const S = V(0, 1.4, 0), E = V(-0.28, 1.4, 0), W = V(-0.53, 1.4, 0);
const POLE = V(0, -1, 0);

describe('two-bone IK', () => {
  it('reaches a target inside the arm length exactly and keeps bone lengths', () => {
    const T = V(-0.3, 1.2, 0.2);
    const s = solveTwoBone(S, E, W, T, POLE);
    expect(s.wrist.distanceTo(T)).toBeLessThan(1e-6);
    expect(s.elbow.distanceTo(S)).toBeCloseTo(0.28, 6);
    expect(s.wrist.distanceTo(s.elbow)).toBeCloseTo(0.25, 6);
    expect(s.reachable).toBe(true);
    expect(s.reach).toBeCloseTo(T.distanceTo(S) / 0.53, 6);
  });
  it('bends the elbow towards the pole', () => {
    const T = V(-0.3, 1.4, 0.1);
    const down = solveTwoBone(S, E, W, T, V(0, -1, 0));
    const up = solveTwoBone(S, E, W, T, V(0, 1, 0));
    expect(down.elbow.y).toBeLessThan(1.4);
    expect(up.elbow.y).toBeGreaterThan(1.4);
  });
  it('flags out-of-reach targets and stretches towards them instead', () => {
    const T = V(-1.5, 1.4, 0.5);
    const s = solveTwoBone(S, E, W, T, POLE);
    expect(s.reach).toBeGreaterThan(1);
    expect(s.reachable).toBe(false);
    // Wrist lies on the shoulder→target line at full arm length.
    const dir = T.clone().sub(S).normalize();
    expect(s.wrist.clone().sub(S).normalize().dot(dir)).toBeCloseTo(1, 6);
    expect(s.wrist.distanceTo(S)).toBeCloseTo(0.53, 3);
  });
  it('uses the 95 % reach threshold that triggers turn/step first', () => {
    const at = (f: number) => solveTwoBone(S, E, W, S.clone().add(V(0, 0, 0.53 * f)), POLE);
    expect(at(0.9).reachable).toBe(true);
    expect(at(0.96).reachable).toBe(false);
    expect(at(0.96).reach).toBeCloseTo(0.96, 6);
    expect(solveTwoBone(S, E, W, S.clone().add(V(0, 0, 0.53 * 0.9)), POLE, 0.85).reachable).toBe(false);
  });
  it('moves real bones so the wrist lands on the target', () => {
    const root = new THREE.Group();
    const upper = new THREE.Bone(), lower = new THREE.Bone(), hand = new THREE.Bone();
    upper.position.copy(S);
    lower.position.set(-0.28, 0, 0);
    hand.position.set(-0.25, 0, 0);
    root.add(upper); upper.add(lower); lower.add(hand);
    root.rotation.y = 0.7; // a turned body must not matter (world-space solve)
    root.updateMatrixWorld(true);
    const T = upper.getWorldPosition(new THREE.Vector3()).add(V(-0.1, -0.25, 0.3));
    const sol = applyTwoBone(upper, lower, hand, T, POLE, 1);
    expect(sol.reachable).toBe(true);
    expect(hand.getWorldPosition(new THREE.Vector3()).distanceTo(T)).toBeLessThan(1e-4);
  });
});

import type * as THREE from 'three';

/**
 * Decision 7 of the technical document: every model sits behind a fixed
 * interface. Today the implementation is a Mixamo mesh (or the procedural
 * placeholder); later a Gaussian-splatting (LHM/LAM) renderer can implement the
 * same interface without touching the board, motion or protocol code.
 */
export type TeacherId = 'm' | 'f';

/** Canonical Mixamo bone names, without the `mixamorig:` prefix. */
export type BoneName =
  | 'Hips' | 'Spine' | 'Spine1' | 'Spine2' | 'Neck' | 'Head' | 'HeadTop_End'
  | 'RightShoulder' | 'RightArm' | 'RightForeArm' | 'RightHand'
  | 'RightHandIndex1' | 'RightHandIndex2' | 'RightHandIndex3' | 'RightHandIndex4'
  | 'LeftShoulder' | 'LeftArm' | 'LeftForeArm' | 'LeftHand'
  | 'LeftHandIndex1' | 'LeftHandIndex2' | 'LeftHandIndex3' | 'LeftHandIndex4'
  | 'RightUpLeg' | 'RightLeg' | 'RightFoot' | 'RightToeBase'
  | 'LeftUpLeg' | 'LeftLeg' | 'LeftFoot' | 'LeftToeBase'
  | 'LeftEye' | 'RightEye';

/** Clip names the app knows. Missing clips fall back gracefully (see MotionEngine). */
export const CLIP_NAMES = [
  'idle', 'idle_listening', 'thinking', 'talking_1', 'talking_2',
  'pointing', 'writing', 'turn_left', 'turn_right', 'walk_short',
] as const;
export type ClipName = (typeof CLIP_NAMES)[number];

export interface AvatarRenderer {
  readonly id: TeacherId;
  /** Add this to the scene. The MotionEngine owns its position and yaw. */
  readonly root: THREE.Object3D;
  readonly mixer: THREE.AnimationMixer;
  readonly clips: Map<string, THREE.AnimationClip>;
  /** True for the procedural stand-in used until the Mixamo GLB exists. */
  readonly isPlaceholder: boolean;
  /** Where the model came from, for the HUD/log. */
  readonly source: string;
  /** Height in metres after normalisation. */
  readonly height: number;
  bone(name: BoneName): THREE.Bone | null;
  /** All morph target names found on the model (may be empty: most Mixamo characters have none). */
  morphNames(): string[];
  /** Set a morph by name on every mesh that has it. Returns false if the model has no such morph. */
  setMorph(name: string, weight: number): boolean;
  setShadows(on: boolean): void;
  /** Advance the animation mixer. IK/look are applied by the MotionEngine afterwards. */
  update(dt: number): void;
  dispose(): void;
}

/** Find a bone by canonical name, accepting `mixamorig:Hips`, `mixamorigHips`, `mixamorig1Hips`, `Hips`. */
export function findBone(root: THREE.Object3D, name: BoneName): THREE.Bone | null {
  let found: THREE.Bone | null = null;
  const want = name.toLowerCase();
  root.traverse((o) => {
    if (found || !(o as THREE.Bone).isBone) return;
    const short = o.name.replace(/^mixamorig\d*[:_]?/i, '').toLowerCase();
    if (short === want) found = o as THREE.Bone;
  });
  return found;
}

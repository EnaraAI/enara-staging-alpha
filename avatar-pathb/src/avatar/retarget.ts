import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Real Mixamo clips on a different rig with the same bone NAMES.
 *
 * Mixamo rigs and the placeholder share bone names and a T-pose rest, but not
 * bone axes (Mixamo bones point +Y along the bone, the placeholder has identity
 * rest rotations). So the clip is baked through world space: for every frame
 * and bone, the source's rotation relative to ITS rest pose
 *     Δ = W_src(t) · W_src(rest)⁻¹
 * is applied on top of the target's rest pose and turned back into local
 * rotations. Hips translation is scaled by the ratio of hip heights.
 *
 * Used while only `public/avatars/anims.glb` exists (animations converted,
 * characters not yet downloaded). Once teacher_<id>.glb exists its own clips
 * are used directly.
 */

const key = (name: string) => name.replace(/^mixamorig\d*[:_]?/i, '').toLowerCase();

export interface AnimLibrary {
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

export async function loadAnimLibrary(url = './avatars/anims.glb'): Promise<AnimLibrary | null> {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(4, buf.byteLength))) !== 'glTF') return null;
    const gltf = await new GLTFLoader().parseAsync(buf, './avatars/');
    return { scene: gltf.scene, clips: gltf.animations };
  } catch (e) {
    console.info('[anims] library not usable:', (e as Error).message);
    return null;
  }
}

/**
 * Bake `lib` clips onto the target skeleton under `dstRoot` (which must be in
 * its rest/T-pose when this runs). Returns clips keyed for the target's bones.
 */
export function retargetClips(lib: AnimLibrary, dstRoot: THREE.Object3D, fps = 30): THREE.AnimationClip[] {
  const src = lib.scene;
  // Map canonical name → source node / target bone.
  const srcBy = new Map<string, THREE.Object3D>();
  src.traverse((o) => { if (/mixamorig/i.test(o.name)) srcBy.set(key(o.name), o); });
  const pairs: { k: string; s: THREE.Object3D; d: THREE.Object3D }[] = [];
  dstRoot.traverse((o) => {
    if (!(o as THREE.Bone).isBone) return;
    const s = srcBy.get(key(o.name));
    if (s) pairs.push({ k: key(o.name), s, d: o });
  });
  if (!pairs.length) return [];
  const dstSet = new Set(pairs.map((p) => p.d));

  // Rest world rotations (relative to each root), with the target in rest pose.
  src.updateMatrixWorld(true);
  dstRoot.updateMatrixWorld(true);
  const srcRootInv = src.getWorldQuaternion(new THREE.Quaternion()).invert();
  const dstRootInv = dstRoot.getWorldQuaternion(new THREE.Quaternion()).invert();
  const wq = (o: THREE.Object3D, rootInv: THREE.Quaternion) => rootInv.clone().multiply(o.getWorldQuaternion(new THREE.Quaternion()));
  const restS = new Map(pairs.map((p) => [p.d, wq(p.s, srcRootInv)]));
  const restD = new Map(pairs.map((p) => [p.d, wq(p.d, dstRootInv)]));
  const hips = pairs.find((p) => p.k === 'hips');
  const srcHipsRest = hips ? hips.s.getWorldPosition(new THREE.Vector3()) : null;
  const dstHipsLocalRest = hips ? hips.d.position.clone() : null;
  const hipScale = hips && srcHipsRest!.y > 0 ? hips.d.getWorldPosition(new THREE.Vector3()).y / srcHipsRest!.y : 1;
  // Parent of each target bone among the mapped bones (else: its rest world rotation is fixed).
  const parentOf = new Map(pairs.map((p) => [p.d, dstSet.has(p.d.parent!) ? p.d.parent! : null]));
  const fixedParentRest = new Map(pairs.map((p) => [p.d, p.d.parent ? wq(p.d.parent, dstRootInv) : new THREE.Quaternion()]));

  const mixer = new THREE.AnimationMixer(src);
  const out: THREE.AnimationClip[] = [];
  for (const clip of lib.clips) {
    mixer.stopAllAction();
    const action = mixer.clipAction(clip);
    action.play();
    const n = Math.max(2, Math.round(clip.duration * fps) + 1);
    const times = new Float32Array(n);
    const qv = new Map(pairs.map((p) => [p.d, new Float32Array(n * 4)]));
    const hv = new Float32Array(n * 3);
    const world = new Map<THREE.Object3D, THREE.Quaternion>();
    for (let i = 0; i < n; i++) {
      const t = Math.min(clip.duration, i / fps);
      times[i] = t;
      mixer.setTime(t);
      src.updateMatrixWorld(true);
      world.clear();
      for (const p of pairs) {
        const delta = wq(p.s, srcRootInv).multiply(restS.get(p.d)!.clone().invert());
        world.set(p.d, delta.multiply(restD.get(p.d)!));
      }
      for (const p of pairs) {
        const par = parentOf.get(p.d);
        const parentWorld = par ? world.get(par)! : fixedParentRest.get(p.d)!;
        const local = parentWorld.clone().invert().multiply(world.get(p.d)!);
        const arr = qv.get(p.d)!;
        if (i > 0) {
          // keep quaternion continuity
          const dot = arr[i * 4 - 4] * local.x + arr[i * 4 - 3] * local.y + arr[i * 4 - 2] * local.z + arr[i * 4 - 1] * local.w;
          if (dot < 0) local.set(-local.x, -local.y, -local.z, -local.w);
        }
        arr.set([local.x, local.y, local.z, local.w], i * 4);
      }
      if (hips) {
        const dp = hips.s.getWorldPosition(new THREE.Vector3()).sub(srcHipsRest!).multiplyScalar(hipScale);
        hv.set([dstHipsLocalRest!.x + dp.x, dstHipsLocalRest!.y + dp.y, dstHipsLocalRest!.z + dp.z], i * 3);
      }
    }
    const tracks: THREE.KeyframeTrack[] = pairs.map((p) => new THREE.QuaternionKeyframeTrack(`${p.d.name}.quaternion`, times, qv.get(p.d)!));
    if (hips) tracks.push(new THREE.VectorKeyframeTrack(`${hips.d.name}.position`, times, hv));
    out.push(new THREE.AnimationClip(clip.name, clip.duration, tracks));
    action.stop();
  }
  mixer.stopAllAction();
  return out;
}

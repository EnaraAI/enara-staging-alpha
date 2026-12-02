import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { findBone, type AvatarRenderer, type BoneName, type CharacterSettings, type TeacherId } from './AvatarRenderer';
import characters from '../../config/characters.json';
import { buildPlaceholder } from './placeholder';
import { loadAnimLibrary, retargetClips, type AnimLibrary } from './retarget';

let libPromise: Promise<AnimLibrary | null> | null = null;

/** Per-character settings (config/characters.json). */
export const SETTINGS = characters as unknown as Record<TeacherId, CharacterSettings>;

/**
 * The Mixamo implementation of AvatarRenderer. It loads
 * `public/avatars/teacher_<id>.glb` (made by `scripts/convert.mjs`) and falls
 * back to the procedural placeholder when the file does not exist yet.
 */
export class MixamoAvatar implements AvatarRenderer {
  readonly root = new THREE.Group();
  readonly mixer: THREE.AnimationMixer;
  readonly clips = new Map<string, THREE.AnimationClip>();
  private boneCache = new Map<BoneName, THREE.Bone | null>();
  private morphMeshes: THREE.Mesh[] = [];

  private constructor(
    readonly id: TeacherId,
    model: THREE.Object3D,
    clips: THREE.AnimationClip[],
    readonly isPlaceholder: boolean,
    readonly source: string,
    readonly height: number,
    readonly settings: CharacterSettings,
  ) {
    this.root.name = `teacher_${id}`;
    this.root.add(model);
    this.mixer = new THREE.AnimationMixer(model);
    for (const c of clips) this.clips.set(c.name, c);
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.morphTargetDictionary && Object.keys(m.morphTargetDictionary).length) this.morphMeshes.push(m);
      if (m.isMesh) m.frustumCulled = false; // skinned bounds are bind-pose only
    });
  }

  static async load(id: TeacherId, baseUrl = './avatars/'): Promise<MixamoAvatar> {
    const settings = SETTINGS[id];
    const url = `${baseUrl}${settings.file}`;
    const lib = () => (new URLSearchParams(location.search).get('clips') === 'placeholder' ? Promise.resolve(null) : (libPromise ??= loadAnimLibrary()));
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      // Vite's dev server answers unknown paths with index.html: check the GLB magic.
      const magic = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)));
      if (magic !== 'glTF') throw new Error('not a GLB (file missing)');
      const gltf = await new GLTFLoader().parseAsync(buf, baseUrl);
      const model = gltf.scene;
      // Non-Mixamo skeletons (or GLBs without clips): bake anims.glb onto this
      // skeleton at load, in its rest pose, before normalising.
      let clips = gltf.animations;
      let source = url;
      if (settings.retarget || !clips.length) {
        const l = await lib();
        if (l) {
          clips = retargetClips(l, model);
          source = `${url} + retargeted clips`;
        }
      }
      normaliseModel(model, settings.height);
      return new MixamoAvatar(id, model, clips.map((c) => prepareClip(c)), false, source, settings.height, settings);
    } catch (err) {
      console.info(`[avatar] ${url} not usable (${(err as Error).message}); using the placeholder teacher.`);
      const p = buildPlaceholder(id);
      // Real Mixamo clips (anims.glb, made by convert.mjs) replace the procedural
      // ones of the same name; the rest keep their placeholder version.
      let clips = p.clips;
      let source = 'placeholder';
      const l = await lib();
      if (l) {
        const real = retargetClips(l, p.root);
        const names = new Set(real.map((c) => c.name));
        clips = [...real, ...p.clips.filter((c) => !names.has(c.name))];
        source = `placeholder + Mixamo clips (${[...names].sort().join(', ')})`;
        console.info(`[avatar] ${source}`);
      }
      return new MixamoAvatar(id, p.root, clips, true, source, p.height, settings);
    }
  }

  bone(name: BoneName): THREE.Bone | null {
    if (!this.boneCache.has(name)) this.boneCache.set(name, findBone(this.root, name));
    return this.boneCache.get(name)!;
  }

  morphNames(): string[] {
    const s = new Set<string>();
    for (const m of this.morphMeshes) Object.keys(m.morphTargetDictionary!).forEach((n) => s.add(n));
    return [...s];
  }

  setMorph(name: string, weight: number): boolean {
    let hit = false;
    for (const m of this.morphMeshes) {
      const i = m.morphTargetDictionary![name];
      if (i !== undefined && m.morphTargetInfluences) {
        m.morphTargetInfluences[i] = weight;
        hit = true;
      }
    }
    return hit;
  }

  setShadows(on: boolean): void {
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = on;
    });
  }

  update(dt: number): void {
    this.mixer.update(dt);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.root.removeFromParent();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => x.dispose());
      }
    });
  }
}

/** Scale a Mixamo model (centimetres, any root transform) to a target height, feet on y=0, centred. */
function normaliseModel(model: THREE.Object3D, targetHeight: number): void {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const h = box.max.y - box.min.y;
  if (h > 0) model.scale.multiplyScalar(targetHeight / h);
  model.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(model);
  const c = b2.getCenter(new THREE.Vector3());
  model.position.x -= c.x;
  model.position.z -= c.z;
  model.position.y -= b2.min.y;
  model.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
}

/**
 * Keep every clip "in place": remove horizontal Hips drift. The MotionEngine
 * moves the root itself (also during walk_short), so the feet and the root
 * never fight. convert.mjs already does this; doing it again here makes the app
 * robust to hand-made GLBs.
 */
function prepareClip(clip: THREE.AnimationClip): THREE.AnimationClip {
  for (const t of clip.tracks) {
    if (!/Hips\.position$/.test(t.name)) continue;
    const v = t.values;
    const x0 = v[0], z0 = v[2];
    for (let i = 0; i < v.length; i += 3) {
      v[i] = x0;
      v[i + 2] = z0;
    }
  }
  return clip;
}

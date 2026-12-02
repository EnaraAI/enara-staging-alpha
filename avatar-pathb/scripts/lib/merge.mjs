/**
 * Clip merging for scripts/convert.mjs, kept separate so it can be unit-tested
 * with GLBs generated in memory (tests/merge.test.mjs).
 *
 * Mixamo rigs share bone names, so an animation exported "without skin" can be
 * copied onto the character by matching node names. Names are compared without
 * the `mixamorig:` / `mixamorig1:` prefix, because Mixamo sometimes numbers it.
 */

import fs from 'node:fs';

const norm = (s) => String(s ?? '').replace(/^mixamorig\d*[:_]?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
/** Aliases from config/bonemap.json (CC4, Unreal, VRM, Biped … → canonical Mixamo names). */
const ALIAS = (() => {
  const m = new Map();
  try {
    const map = JSON.parse(fs.readFileSync(new URL('../../config/bonemap.json', import.meta.url), 'utf8'));
    for (const [canon, names] of Object.entries(map)) {
      if (canon.startsWith('_') || !Array.isArray(names)) continue;
      m.set(norm(canon), norm(canon));
      for (const n of names) m.set(norm(n), norm(canon));
    }
  } catch {
    /* no bonemap: Mixamo names only */
  }
  return m;
})();

/** "mixamorig:LeftArm", "mixamorig1:LeftArm", "mixamorigLeftArm", "CC_Base_L_Upperarm" → "leftarm" */
export function boneKey(name) {
  const k = norm(name);
  return ALIAS.get(k) ?? k;
}

/** True when the skeleton uses Mixamo names (clips can be copied as-is). */
export function isMixamoSkeleton(doc) {
  return doc.getRoot().listNodes().some((n) => /^mixamorig\d*[:_]?hips$/i.test(n.getName()));
}

/**
 * Copy every animation of `animDoc` onto `charDoc` as ONE clip named `clipName`.
 * Options:
 *   inPlace: remove horizontal (x/z) drift of the Hips translation (root motion).
 * Returns { clip, channels, skipped } — skipped lists target nodes with no match.
 */
export function mergeClip(charDoc, animDoc, clipName, { inPlace = true } = {}) {
  const root = charDoc.getRoot();
  const byKey = new Map();
  for (const n of root.listNodes()) {
    const k = boneKey(n.getName());
    if (k && !byKey.has(k)) byKey.set(k, n);
  }
  const buffer = root.listBuffers()[0] ?? charDoc.createBuffer();
  const anims = animDoc.getRoot().listAnimations();
  if (!anims.length) throw new Error('no animation in file');
  // Replace an existing clip of the same name (re-running convert is idempotent).
  for (const a of root.listAnimations()) if (a.getName() === clipName) disposeAnimation(a);
  const clip = charDoc.createAnimation(clipName);
  let channels = 0;
  const skipped = new Set();
  for (const src of anims) {
    for (const ch of src.listChannels()) {
      const target = ch.getTargetNode();
      const path = ch.getTargetPath();
      const s = ch.getSampler();
      if (!target || !s) continue;
      const key = boneKey(target.getName());
      const node = byKey.get(key);
      if (!node) {
        skipped.add(target.getName());
        continue;
      }
      const input = s.getInput(), output = s.getOutput();
      let out = output.getArray().slice();
      if (inPlace && path === 'translation' && key === 'hips') out = stripRootMotion(out, output.getElementSize());
      const inAcc = charDoc.createAccessor().setType(input.getType()).setArray(input.getArray().slice()).setBuffer(buffer);
      const outAcc = charDoc.createAccessor().setType(output.getType()).setArray(out).setBuffer(buffer);
      const sampler = charDoc.createAnimationSampler().setInput(inAcc).setOutput(outAcc).setInterpolation(s.getInterpolation());
      clip.addSampler(sampler);
      clip.addChannel(charDoc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
      channels++;
    }
  }
  if (!channels) {
    clip.dispose();
    throw new Error('no channel matched a bone of the character (different rig?)');
  }
  return { clip, channels, skipped: [...skipped] };
}

/** Keep x/z at the first frame's value (Mixamo "in place"), keep y (bobbing). */
export function stripRootMotion(values, stride = 3) {
  const out = values.slice();
  const x0 = out[0], z0 = out[2];
  for (let i = 0; i < out.length; i += stride) {
    out[i] = x0;
    out[i + 2] = z0;
  }
  return out;
}

/** Remove the clips that came with the character file itself (T-pose takes etc.). */
export function dropCharacterClips(charDoc) {
  const names = [];
  for (const a of charDoc.getRoot().listAnimations()) disposeAnimation(a, names);
  return names;
}

function disposeAnimation(a, names = []) {
  names.push(a.getName());
  for (const s of a.listSamplers()) {
    const accs = [s.getInput(), s.getOutput()];
    s.dispose();
    // Only drop accessors nothing else uses any more.
    for (const acc of accs) if (acc && acc.listParents().every((p) => p.propertyType === 'Root')) acc.dispose();
  }
  a.dispose();
  return names;
}

/** Max horizontal (x/z) distance the Hips travel from their first frame, in file units (m after FBX2glTF). */
export function hipsDrift(animDoc) {
  let max = 0;
  for (const a of animDoc.getRoot().listAnimations()) {
    for (const ch of a.listChannels()) {
      if (ch.getTargetPath() !== 'translation' || boneKey(ch.getTargetNode()?.getName()) !== 'hips') continue;
      const v = ch.getSampler().getOutput().getArray();
      for (let i = 0; i < v.length; i += 3) max = Math.max(max, Math.hypot(v[i] - v[0], v[i + 2] - v[2]));
    }
  }
  return max;
}

/**
 * Mixamo "nonPBR" materials arrive from FBX2glTF as metallic = 1 with a
 * glossiness-derived metal/rough texture (renders almost black), body set to
 * BLEND and hair with base alpha 0 (invisible). Make them sane PBR:
 * non-metallic, opaque body, alpha-tested hair/eyelashes, and drop the
 * metal/rough texture (unused for a stylised teacher, saves megabytes).
 * Returns a list of changes for the log.
 */
export function fixMixamoMaterials(doc) {
  const changes = [];
  for (const m of doc.getRoot().listMaterials()) {
    const name = m.getName();
    const cut = /hair|lash|brow/i.test(name);
    const mr = m.getMetallicRoughnessTexture();
    if (mr) m.setMetallicRoughnessTexture(null);
    m.setMetallicFactor(0).setRoughnessFactor(cut ? 0.6 : 0.8);
    const f = m.getBaseColorFactor();
    m.setBaseColorFactor([1, 1, 1, 1]);
    if (cut) m.setAlphaMode('MASK').setAlphaCutoff(0.5).setDoubleSided(true);
    else m.setAlphaMode('OPAQUE');
    changes.push(`${name}: metallic→0${mr ? ', metal/rough texture dropped' : ''}, alpha ${cut ? 'MASK' : 'OPAQUE'} (was factor ${f.map((x) => +x.toFixed(2)).join(',')})`);
  }
  for (const t of doc.getRoot().listTextures()) if (t.listParents().every((p) => p.propertyType === 'Root')) t.dispose();
  return changes;
}

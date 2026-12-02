import { describe, expect, it } from 'vitest';
import { Document, NodeIO } from '@gltf-transform/core';
import { boneKey, dropCharacterClips, mergeClip, stripRootMotion } from '../scripts/lib/merge.mjs';

/** A tiny "character" GLB: Mixamo-named joints + a T-pose take, like a Mixamo export. */
function makeCharacter() {
  const doc = new Document();
  const buf = doc.createBuffer();
  const hips = doc.createNode('mixamorig:Hips').setTranslation([0, 100, 0]);
  const arm = doc.createNode('mixamorig:RightArm');
  const head = doc.createNode('mixamorig:Head');
  hips.addChild(arm).addChild(head);
  doc.createScene().addChild(hips);
  doc.createSkin('skin').addJoint(hips).addJoint(arm).addJoint(head);
  const t = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0])).setBuffer(buf);
  const v = doc.createAccessor().setType('VEC3').setArray(new Float32Array([0, 100, 0])).setBuffer(buf);
  const s = doc.createAnimationSampler().setInput(t).setOutput(v);
  doc.createAnimation('Take 001').addSampler(s).addChannel(doc.createAnimationChannel().setTargetNode(hips).setTargetPath('translation').setSampler(s));
  return doc;
}

/** A "without skin" animation GLB: same rig, numbered prefix, root motion, one extra bone. */
function makeAnim() {
  const doc = new Document();
  const buf = doc.createBuffer();
  const hips = doc.createNode('mixamorig1:Hips');
  const arm = doc.createNode('mixamorig1:RightArm');
  const extra = doc.createNode('mixamorig1:LeftToe_End');
  hips.addChild(arm).addChild(extra);
  doc.createScene().addChild(hips);
  const anim = doc.createAnimation('mixamo.com');
  const times = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, 0.5, 1])).setBuffer(buf);
  const add = (node, path, type, arr) => {
    const out = doc.createAccessor().setType(type).setArray(new Float32Array(arr)).setBuffer(buf);
    const s = doc.createAnimationSampler().setInput(times).setOutput(out).setInterpolation('LINEAR');
    anim.addSampler(s).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(s));
  };
  add(hips, 'translation', 'VEC3', [0, 100, 0, 20, 102, 5, 40, 100, 10]);
  add(arm, 'rotation', 'VEC4', [0, 0, 0, 1, 0, 0, 0.38, 0.92, 0, 0, 0, 1]);
  add(extra, 'rotation', 'VEC4', [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  return doc;
}

const io = new NodeIO();
const roundTrip = async (doc) => io.readBinary(await io.writeBinary(doc));

describe('convert.mjs clip merge (generated GLBs)', () => {
  it('normalises Mixamo bone names', () => {
    expect(boneKey('mixamorig:LeftArm')).toBe('leftarm');
    expect(boneKey('mixamorig12:LeftArm')).toBe('leftarm');
    expect(boneKey('mixamorigLeftArm')).toBe('leftarm');
  });
  it('maps other humanoid skeletons through config/bonemap.json', () => {
    expect(boneKey('CC_Base_L_Upperarm')).toBe('leftarm'); // Reallusion CC4
    expect(boneKey('upperarm_r')).toBe('rightarm'); // Unreal Mannequin
    expect(boneKey('J_Bip_R_UpperArm')).toBe('rightarm'); // VRM / VRoid
    expect(boneKey('Bip01 R UpperArm')).toBe('rightarm'); // Biped / Rocketbox
    expect(boneKey('Bip01_R_UpperArm')).toBe('rightarm');
    expect(boneKey('RightHandIndex1')).toBe('righthandindex1'); // RPM / Avaturn (no prefix)
  });
  it('drops the character take and merges an animation by bone name', async () => {
    const char = await roundTrip(makeCharacter());
    const anim = await roundTrip(makeAnim());
    expect(dropCharacterClips(char)).toEqual(['Take 001']);
    const r = mergeClip(char, anim, 'idle');
    expect(r.channels).toBe(2);
    expect(r.skipped).toEqual(['mixamorig1:LeftToe_End']);
    const back = await roundTrip(char);
    const clips = back.getRoot().listAnimations();
    expect(clips.map((a) => a.getName())).toEqual(['idle']);
    const targets = clips[0].listChannels().map((c) => `${c.getTargetNode().getName()}.${c.getTargetPath()}`).sort();
    expect(targets).toEqual(['mixamorig:Hips.translation', 'mixamorig:RightArm.rotation']);
    // Root motion removed (x/z frozen, y bob kept).
    const hipsOut = clips[0].listChannels().find((c) => c.getTargetPath() === 'translation').getSampler().getOutput().getArray();
    expect([...hipsOut]).toEqual([0, 100, 0, 0, 102, 0, 0, 100, 0]);
  });
  it('keeps root motion when asked (walk_short) and is idempotent per clip name', async () => {
    const char = await roundTrip(makeCharacter());
    const anim = await roundTrip(makeAnim());
    mergeClip(char, anim, 'walk_short', { inPlace: false });
    mergeClip(char, anim, 'walk_short', { inPlace: false });
    const clips = char.getRoot().listAnimations().filter((a) => a.getName() === 'walk_short');
    expect(clips.length).toBe(1);
    const out = clips[0].listChannels().find((c) => c.getTargetPath() === 'translation').getSampler().getOutput().getArray();
    expect(out[6]).toBe(40);
  });
  it('fails clearly for a different rig', async () => {
    const char = await roundTrip(makeCharacter());
    const other = new Document();
    const n = other.createNode('SomeUnknownRoot');
    other.createScene().addChild(n);
    const t = other.createAccessor().setType('SCALAR').setArray(new Float32Array([0]));
    const s = other.createAnimationSampler().setInput(t).setOutput(other.createAccessor().setType('VEC3').setArray(new Float32Array([0, 0, 0])));
    other.createAnimation('x').addSampler(s).addChannel(other.createAnimationChannel().setTargetNode(n).setTargetPath('translation').setSampler(s));
    expect(() => mergeClip(char, other, 'idle')).toThrow(/different rig/);
  });
  it('stripRootMotion keeps the first frame x/z', () => {
    expect([...stripRootMotion(new Float32Array([1, 2, 3, 4, 5, 6]))]).toEqual([1, 2, 3, 1, 5, 3]);
  });
});

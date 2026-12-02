import { describe, expect, it } from 'vitest';
import { canonicalBoneKey } from '../src/avatar/bonemap';
import characters from '../config/characters.json';

describe('bone map + character settings (drop-in characters)', () => {
  it('normalises Mixamo prefixes and maps other humanoid rigs', () => {
    expect(canonicalBoneKey('mixamorig11:RightForeArm')).toBe('rightforearm');
    expect(canonicalBoneKey('mixamorigRightHand')).toBe('righthand');
    expect(canonicalBoneKey('CC_Base_R_Forearm')).toBe('rightforearm');
    expect(canonicalBoneKey('lowerarm_r')).toBe('rightforearm');
    expect(canonicalBoneKey('J_Bip_C_Head')).toBe('head');
    expect(canonicalBoneKey('Bip01_R_Hand')).toBe('righthand');
    expect(canonicalBoneKey('HeadTop_End')).toBe('headtopend');
  });
  it('has complete settings for both teachers', () => {
    for (const id of ['m', 'f'] as const) {
      const c = characters[id];
      expect(c.file).toMatch(/\.glb$/);
      expect(c.height).toBeGreaterThan(1.4);
      expect(c.standOffset).toHaveLength(2);
      expect(c.elbowPole).toHaveLength(3);
      expect(c.face).toHaveLength(3);
    }
  });
});

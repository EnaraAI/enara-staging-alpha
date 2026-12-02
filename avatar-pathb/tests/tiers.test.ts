import { describe, expect, it } from 'vitest';
import { AutoDowngrade, classifyGpu, decideTier, FpsMeter } from '../src/tiers/tiers';

describe('quality tiers', () => {
  it('classifies renderer strings', () => {
    expect(classifyGpu('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)')).toBe('software');
    expect(classifyGpu('Mali-G52 MC2')).toBe('weak');
    expect(classifyGpu('Adreno (TM) 640')).toBe('ok');
    expect(classifyGpu('ANGLE (NVIDIA GeForce RTX 3060)')).toBe('ok');
  });
  it('decides A/B/C from GPU class + probe fps', () => {
    expect(decideTier('ok', 60)).toBe('A');
    expect(decideTier('ok', 30)).toBe('B');
    expect(decideTier('weak', 60)).toBe('B');
    expect(decideTier('ok', 12)).toBe('C');
  });
  it('measures a rolling fps', () => {
    const m = new FpsMeter(1000);
    for (let t = 0; t <= 1000; t += 40) m.tick(t);
    expect(m.fps).toBeCloseTo(25, 0);
  });
  it('drops one tier after 3 s under 80 % of the target, never upgrades', () => {
    const d = new AutoDowngrade(3000);
    d.grace(0, 0);
    expect(d.check(1000, 'A', 20)).toBeNull();
    expect(d.check(3500, 'A', 20)).toBeNull();
    expect(d.check(4100, 'A', 20)).toBe('B');
    expect(d.check(5000, 'B', 60)).toBeNull();
    expect(d.check(9000, 'C', 1)).toBeNull();
  });
});

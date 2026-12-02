/**
 * Quality tiers (document, "devices and performance"):
 *
 *   A  modern laptop / phone / tablet   full avatar + board          30 fps
 *   B  mid phone, old laptop            lighter avatar, waist-up     24 fps
 *   C  weak Chromebook / old phone      static 2D avatar, board and
 *                                       audio fully working          lesson never stops
 *
 * On load: the GPU name (WEBGL_debug_renderer_info) + a 2-second fps probe.
 * During the lesson the tier drops by itself if fps falls.
 */
export type Tier = 'A' | 'B' | 'C';

export interface TierSettings {
  shadows: boolean;
  env: boolean;
  maxPixelRatio: number;
  camera: 'full' | 'upper';
  targetFps: number;
  /** Max board-texture uploads per second while writing. */
  boardHz: number;
  render3d: boolean;
}

export const TIERS: Record<Tier, TierSettings> = {
  A: { shadows: true, env: true, maxPixelRatio: 2, camera: 'full', targetFps: 30, boardHz: 60, render3d: true },
  B: { shadows: false, env: false, maxPixelRatio: 1.25, camera: 'upper', targetFps: 24, boardHz: 30, render3d: true },
  C: { shadows: false, env: false, maxPixelRatio: 1, camera: 'full', targetFps: 0, boardHz: 30, render3d: false },
};

export type GpuClass = 'software' | 'weak' | 'ok' | 'unknown';

export function gpuName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  return String(r ?? '');
}

/** Rough classes from the renderer string. The fps probe has the final word. */
export function classifyGpu(name: string): GpuClass {
  const n = name.toLowerCase();
  if (!n) return 'unknown';
  if (/swiftshader|llvmpipe|software|softpipe|microsoft basic render/.test(n)) return 'software';
  if (/mali-(4|t6|t7|g31|g51|g52)|adreno \(tm\) [2-5]\d\d|powervr|sgx|videocore|intel\(r\) hd graphics( [2-5]\d{3})?$|gma/.test(n)) return 'weak';
  return 'ok';
}

/** Decide the tier from the GPU class and the measured fps (with tier-A settings). */
export function decideTier(gpu: GpuClass, fps: number): Tier {
  if (fps < 20) return 'C';
  if (fps < 40 || gpu === 'weak' || gpu === 'software') return 'B';
  return 'A';
}

/** Rolling fps over the last `windowMs`. */
export class FpsMeter {
  private frames: number[] = [];
  constructor(private windowMs = 2000) {}
  tick(nowMs: number): void {
    this.frames.push(nowMs);
    while (this.frames.length && nowMs - this.frames[0] > this.windowMs) this.frames.shift();
  }
  get fps(): number {
    if (this.frames.length < 2) return 0;
    const span = this.frames[this.frames.length - 1] - this.frames[0];
    return span > 0 ? ((this.frames.length - 1) * 1000) / span : 0;
  }
  reset(): void {
    this.frames = [];
  }
}

/**
 * Auto-downgrade: if the rolling fps stays under 80 % of the tier's target for
 * `holdMs`, drop one tier. Never upgrades by itself (avoids flapping).
 */
export class AutoDowngrade {
  private lowSince: number | null = null;
  private graceUntil = 0;
  constructor(private holdMs = 3000) {}
  grace(nowMs: number, ms = 3000): void {
    this.graceUntil = nowMs + ms;
    this.lowSince = null;
  }
  check(nowMs: number, tier: Tier, fps: number): Tier | null {
    if (tier === 'C' || nowMs < this.graceUntil) return null;
    const target = TIERS[tier].targetFps;
    if (fps > 0 && fps < target * 0.8) {
      this.lowSince ??= nowMs;
      if (nowMs - this.lowSince >= this.holdMs) {
        this.grace(nowMs, 6000); // one step at a time
        return tier === 'A' ? 'B' : 'C';
      }
    } else this.lowSince = null;
    return null;
  }
}

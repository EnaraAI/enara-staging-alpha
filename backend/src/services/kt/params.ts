// Knowledge tracing (docs/specs/knowledge-tracing.md): skill parameters, their defaults and bounds, and item-format guess rules.
// Pure data and functions. No database, no subject, no LMS: subjects and formats arrive as data (models KtSubject, ItemFormat).

export const KT_PARAM_VERSION = 'kt-v1';

/** A skill's BKT parameters. G is optional: without it the item format sets the guess rate. H is in days. */
export interface KtParams {
  L0: number;
  T: number;
  G?: number;
  S: number;
  H: number;
}

export const KT_DEFAULTS: Readonly<Required<Omit<KtParams, 'G'>>> = Object.freeze({ L0: 0.2, T: 0.1, S: 0.1, H: 7 });
/** The youngest age band may slip more (spec: S <= 0.15). */
export const KT_YOUNGEST_MAX_SLIP = 0.15;

export const KT_BOUNDS = Object.freeze({
  L0: [0, 1] as const,
  T: [0.01, 0.5] as const,
  G: [0, 0.3] as const,
  S: [0, 0.1] as const,
  H: [1, 180] as const,
});

/** Problems with a skill's parameters (empty = valid). youngest: the youngest age band, whose slip bound is 0.15. */
export function paramProblems(p: Partial<KtParams> | null | undefined, opts: { youngest?: boolean } = {}): string[] {
  if (!p) return [];
  const out: string[] = [];
  const check = (k: keyof KtParams, lo: number, hi: number) => {
    const v = p[k];
    if (v === undefined || v === null) return;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) out.push(`${k} must be between ${lo} and ${hi}`);
  };
  check('L0', ...KT_BOUNDS.L0);
  check('T', ...KT_BOUNDS.T);
  check('G', ...KT_BOUNDS.G);
  check('S', KT_BOUNDS.S[0], opts.youngest ? KT_YOUNGEST_MAX_SLIP : KT_BOUNDS.S[1]);
  check('H', ...KT_BOUNDS.H);
  return out;
}

/** Fills missing parameters with the defaults (clamped to the bounds). */
export function resolveParams(p: Partial<KtParams> | null | undefined, opts: { youngest?: boolean; defaultH?: number } = {}): KtParams {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  return {
    L0: clamp(n(p?.L0, KT_DEFAULTS.L0), ...KT_BOUNDS.L0),
    T: clamp(n(p?.T, KT_DEFAULTS.T), ...KT_BOUNDS.T),
    ...(typeof p?.G === 'number' && Number.isFinite(p.G) ? { G: clamp(p.G, ...KT_BOUNDS.G) } : {}),
    S: clamp(n(p?.S, KT_DEFAULTS.S), KT_BOUNDS.S[0], opts.youngest ? KT_YOUNGEST_MAX_SLIP : KT_BOUNDS.S[1]),
    H: clamp(n(p?.H, opts.defaultH ?? KT_DEFAULTS.H), ...KT_BOUNDS.H),
  };
}

// ------------------------------------------------------------------------------------------------ item formats

/** How a format's guess rate is worked out at grade time. */
export const GUESS_RULES = ['fixed', 'one_over_options', 'one_over_factorial'] as const;
export type GuessRule = (typeof GUESS_RULES)[number];

export interface ItemFormatDef {
  id: string;
  name: string;
  /** Used when the rule needs a count the item does not give. */
  defaultGuess: number;
  guessRule: GuessRule;
}

/** Ordering guesses (1/n!) are capped here, as the plan's format table says; 1/options is the real chance and is not capped. */
export const FORMAT_GUESS_CAP = 0.3;

/**
 * Guess rate for one item: from the format's rule and the item's option count when known, else the format default.
 * Unknown formats are treated as free response (0.02), the safest assumption for crediting a right answer.
 */
export function guessFor(format: ItemFormatDef | undefined, optionCount?: number): number {
  if (!format) return 0.02;
  const n = typeof optionCount === 'number' && Number.isFinite(optionCount) && optionCount >= 2 ? Math.floor(optionCount) : undefined;
  if (format.guessRule === 'one_over_options' && n) return 1 / n;
  if (format.guessRule === 'one_over_factorial' && n) {
    let f = 1;
    for (let i = 2; i <= Math.min(n, 12); i += 1) f *= i;
    return Math.min(FORMAT_GUESS_CAP, 1 / f);
  }
  return format.defaultGuess;
}

/** Support level h from the evidence's assistance level (plan §2.4). */
export const SUPPORT_BY_ASSISTANCE: Readonly<Record<string, number>> = Object.freeze({ none: 0, hint: 0.33, guided: 0.66, worked_solution: 1 });

export const KT_ENGINE_MODES = ['off', 'shadow', 'on'] as const;
export type KtEngineMode = (typeof KT_ENGINE_MODES)[number];

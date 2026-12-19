// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md). Switch LMS_ACCESSIBILITY_ENABLED ("true"): off = nothing changes for
// anyone (every route answers 404, no student side reads a profile).
//
// Which settings a student gets:
//   1. the student's own profile, when one is set, as a whole (field by field it would mix two people's decisions);
//   2. otherwise their classes' profiles; a student in several classes with one gets the most support of each field
//      (the larger text size and wait, and any switch that is on in one of them);
//   3. otherwise none (the app looks as before).
import {
  AccessibilityProfile, BOOLEAN_FIELDS, NO_SETTINGS, SETTING_FIELDS, TEXT_SIZES, WAIT_SECONDS, WEEK2_FIELDS,
  type AccessibilitySettings, type TextSize, type WaitSeconds,
} from '../models/AccessibilityProfile';
import { AppError } from '../middleware/errorHandler';

export const ACCESSIBILITY_FLAG = 'LMS_ACCESSIBILITY_ENABLED';

export function accessibilityOn(source: NodeJS.ProcessEnv = process.env): boolean {
  return String(source[ACCESSIBILITY_FLAG] ?? '').trim().toLowerCase() === 'true';
}

/**
 * The request body { settings: {...} | null }. Every field is required with an exact value (no casing, strings for numbers,
 * or extra keys); null clears the profile. Week 2's four switches may be left out (a page saved before week 2): left out = off.
 */
export function settingsFromBody(body: unknown): AccessibilitySettings | null {
  const bad = (msg: string) => new AppError(msg, 400, 'VALIDATION_ERROR');
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('settings' in body)) throw bad('settings is required: the full settings, or null to clear');
  const s = (body as { settings: unknown }).settings;
  if (s === null) return null;
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw bad('settings must be an object, or null to clear');
  const extra = Object.keys(s).filter((k) => !(SETTING_FIELDS as readonly string[]).includes(k));
  if (extra.length) throw bad(`Unknown setting: ${extra.slice(0, 3).join(', ')}`);
  const v = s as Record<string, unknown>;
  if (!(TEXT_SIZES as readonly unknown[]).includes(v.textSize)) throw bad(`textSize must be exactly one of ${TEXT_SIZES.join(', ')}`);
  if (!(WAIT_SECONDS as readonly unknown[]).includes(v.extraWaitSeconds)) throw bad(`extraWaitSeconds must be exactly one of ${WAIT_SECONDS.join(', ')}`);
  const optional = new Set<string>(WEEK2_FIELDS);
  for (const f of BOOLEAN_FIELDS) {
    if (v[f] === undefined && optional.has(f)) continue;
    if (typeof v[f] !== 'boolean') throw bad(`${f} must be true or false`);
  }
  return {
    textSize: v.textSize as TextSize,
    highContrast: v.highContrast as boolean,
    reduceMotion: v.reduceMotion as boolean,
    readAloud: v.readAloud as boolean,
    captionsDefault: v.captionsDefault as boolean,
    visualAlerts: v.visualAlerts as boolean,
    typeInsteadOfSpeaking: v.typeInsteadOfSpeaking as boolean,
    extraWaitSeconds: v.extraWaitSeconds as WaitSeconds,
    noPronunciationMarks: v.noPronunciationMarks as boolean,
    enaraVoice: v.enaraVoice === true,
    pictureDescriptions: v.pictureDescriptions === true,
    voiceCommands: v.voiceCommands === true,
    symbolBoard: v.symbolBoard === true,
  };
}

/** Only the known fields (a stored row may carry Mongo extras; a week 1 row lacks week 2's, which read as off). */
export function cleanSettings(s: Partial<AccessibilitySettings> | null | undefined): AccessibilitySettings | null {
  if (!s) return null;
  const out = { ...NO_SETTINGS };
  if ((TEXT_SIZES as readonly unknown[]).includes(s.textSize)) out.textSize = s.textSize as TextSize;
  if ((WAIT_SECONDS as readonly unknown[]).includes(s.extraWaitSeconds)) out.extraWaitSeconds = s.extraWaitSeconds as WaitSeconds;
  for (const f of BOOLEAN_FIELDS) out[f] = s[f] === true;
  return out;
}

/** Several classes' settings into one: the most support of each field. */
export function combineClassSettings(list: (AccessibilitySettings | null | undefined)[]): AccessibilitySettings | null {
  const present = list.map(cleanSettings).filter((s): s is AccessibilitySettings => !!s);
  if (!present.length) return null;
  const out = { ...NO_SETTINGS };
  for (const s of present) {
    out.textSize = Math.max(out.textSize, s.textSize) as TextSize;
    out.extraWaitSeconds = Math.max(out.extraWaitSeconds, s.extraWaitSeconds) as WaitSeconds;
    for (const f of BOOLEAN_FIELDS) out[f] = out[f] || s[f];
  }
  return out;
}

export type EffectiveSource = 'student' | 'class' | 'none';
export interface EffectiveAccessibility { settings: AccessibilitySettings | null; source: EffectiveSource }

/** The student's own settings win as a whole; otherwise their classes' settings combined; otherwise none. */
export function effectiveSettings(own: AccessibilitySettings | null | undefined, classes: (AccessibilitySettings | null | undefined)[]): EffectiveAccessibility {
  const mine = cleanSettings(own);
  if (mine) return { settings: mine, source: 'student' };
  const cls = combineClassSettings(classes);
  return cls ? { settings: cls, source: 'class' } : { settings: null, source: 'none' };
}

/** Who may change a profile: the director (workspace admin) for any student or class of their school, a teacher only for the
 *  students and classes they teach. 'not_found' for a teacher outside their classes (as elsewhere: another class's records
 *  are not shown to exist). Everyone else: 'forbidden'. */
export function writeDecision(role: string | undefined, teaches: boolean): 'allowed' | 'not_found' | 'forbidden' {
  if (role === 'admin') return 'allowed';
  if (role === 'teacher') return teaches ? 'allowed' : 'not_found';
  return 'forbidden';
}

/** The effective settings of one student (switch on only; null otherwise). Never throws: a lookup failure gives no settings. */
export async function studentAccessibility(studentId: string | undefined, institutionId: string | undefined): Promise<EffectiveAccessibility | null> {
  if (!accessibilityOn() || !studentId || !institutionId) return null;
  try {
    const own = await AccessibilityProfile.findOne({ institutionId, scope: 'student', targetId: studentId }).select('settings').lean();
    if (own) return effectiveSettings(own.settings, []);
    const classProfiles = await AccessibilityProfile.find({ institutionId, scope: 'class' }).select('targetId settings').lean();
    if (!classProfiles.length) return { settings: null, source: 'none' };
    const { getEnrolledInstances } = await import('./studentCourseService');
    const mine = new Set((await getEnrolledInstances(studentId)).map((c) => c.id));
    return effectiveSettings(null, classProfiles.filter((p) => mine.has(p.targetId)).map((p) => p.settings));
  } catch {
    return null;
  }
}

/** One field of a student's effective settings (false when the switch is off or nothing is set). */
export async function studentHas(studentId: string | undefined, institutionId: string | undefined, field: 'typeInsteadOfSpeaking' | 'noPronunciationMarks' | (typeof WEEK2_FIELDS)[number]): Promise<boolean> {
  const eff = await studentAccessibility(studentId, institutionId);
  return eff?.settings?.[field] === true;
}

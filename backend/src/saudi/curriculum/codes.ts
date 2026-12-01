// Stable ENARA codes for the school's textbook structure (Saudi pack PR 11). No official MOE learning-outcome codes were found in a
// public, citable list, so each unit and lesson gets ENR-SA.<subject>.G<grade>.S<semester>.U<unit>[.L<lesson>], shown as an ENARA
// code, never as an official one. Under knowledge tracing these codes sit in the SA-MOE framework. No dependencies (the seed uses it).
export const SA_MOE_FRAMEWORK = 'SA-MOE';

const SUBJECT_CODES: [RegExp, string][] = [
  [/رياضيات/, 'MATH'], [/علوم/, 'SCI'], [/لغتي|العربية|لغة عربية/, 'ARB'], [/إنجليزي|انجليزي/, 'ENG'], [/اجتماعي/, 'SOC'],
  [/فني|الفنية/, 'ART'], [/إسلامي|اسلامي|قرآن|توحيد|فقه|حديث/, 'ISL'], [/رقمي|حاسب/, 'DIG'], [/بدني|صحية/, 'PE'],
];

/** The subject's code in ENARA codes (a stable short code from its Arabic name). */
export function subjectCode(name: string): string {
  for (const [re, code] of SUBJECT_CODES) if (re.test(name)) return code;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return `S${(h % 100000).toString(36).toUpperCase()}`;
}

export const lessonCode = (subj: string, grade: number, sem: number, u: number, l?: number) => `ENR-SA.${subj}.G${grade}.S${sem}.U${u}${l ? `.L${l}` : ''}`;

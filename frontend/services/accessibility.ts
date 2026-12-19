// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; switch LMS_ACCESSIBILITY_ENABLED on the server).
// A student's accessibility settings are set by their teacher or the director, never by the student: the app reads them
// (GET /api/me/accessibility, 404 while the switch is off) and applies them. Off, or nothing set: the app looks as before.
import { useEffect, useState } from 'react';
import { apiRequest } from './apiService';

export type TextSize = 100 | 150 | 200;
export type WaitSeconds = 0 | 3 | 6;
export interface A11ySettings {
  textSize: TextSize;
  highContrast: boolean;
  reduceMotion: boolean;
  readAloud: boolean;
  captionsDefault: boolean;
  visualAlerts: boolean;
  typeInsteadOfSpeaking: boolean;
  extraWaitSeconds: WaitSeconds;
  noPronunciationMarks: boolean;
  // Week 2 (docs/accessibility/WEEK2_NOTES.md).
  enaraVoice: boolean;
  pictureDescriptions: boolean;
  voiceCommands: boolean;
  symbolBoard: boolean;
}
export const TEXT_SIZES: TextSize[] = [100, 150, 200];
export const WAIT_SECONDS: WaitSeconds[] = [0, 3, 6];
export const NO_SETTINGS: A11ySettings = {
  textSize: 100, highContrast: false, reduceMotion: false, readAloud: false, captionsDefault: false,
  visualAlerts: false, typeInsteadOfSpeaking: false, extraWaitSeconds: 0, noPronunciationMarks: false,
  enaraVoice: false, pictureDescriptions: false, voiceCommands: false, symbolBoard: false,
};

export type PresetId = 'sight' | 'hearing' | 'speech';
/** Shortcuts on the staff page: each fills its fields (the rest stay as they are). */
export const PRESETS: Record<PresetId, { en: string; ar: string; fill: Partial<A11ySettings> }> = {
  sight: { en: 'Sight', ar: 'البصر', fill: { textSize: 200, highContrast: true, reduceMotion: true, readAloud: true, enaraVoice: true, pictureDescriptions: true, voiceCommands: true } },
  hearing: { en: 'Hearing', ar: 'السمع', fill: { captionsDefault: true, visualAlerts: true } },
  speech: { en: 'Speech', ar: 'النطق', fill: { typeInsteadOfSpeaking: true, extraWaitSeconds: 6, noPronunciationMarks: true, symbolBoard: true } },
};

export function applyPreset(current: A11ySettings, preset: PresetId): A11ySettings {
  return { ...current, ...PRESETS[preset].fill };
}

// ---- Labels (English and Arabic, equal).
export type Bi = { en: string; ar: string };
export const A11Y_FIELDS: { key: Exclude<keyof A11ySettings, 'textSize' | 'extraWaitSeconds'>; en: string; ar: string }[] = [
  { key: 'highContrast', en: 'High contrast (yellow on black)', ar: 'تباين عالٍ (أصفر على أسود)' },
  { key: 'reduceMotion', en: 'Reduce motion', ar: 'تقليل الحركة' },
  { key: 'readAloud', en: 'Read aloud button (device voice)', ar: 'زر القراءة بصوت عالٍ (صوت الجهاز)' },
  { key: 'captionsDefault', en: 'Captions on in live calls', ar: 'الترجمة النصية مفعّلة في الحصة المباشرة' },
  { key: 'visualAlerts', en: 'Visual alerts in live calls', ar: 'تنبيهات مرئية في الحصة المباشرة' },
  { key: 'typeInsteadOfSpeaking', en: 'Type instead of speaking', ar: 'الكتابة بدل الكلام' },
  { key: 'noPronunciationMarks', en: 'No pronunciation marks', ar: 'بدون درجات للنطق' },
  // Week 2.
  { key: 'enaraVoice', en: "Read aloud in ENARA's voice (highlighted, sentence by sentence)", ar: 'القراءة بصوت إنارة (جملة جملة مع التظليل)' },
  { key: 'pictureDescriptions', en: 'Picture descriptions shown and read aloud', ar: 'وصف الصور معروض ومقروء' },
  { key: 'voiceCommands', en: 'Voice commands (move and answer by voice)', ar: 'أوامر صوتية (التنقل والإجابة بالصوت)' },
  { key: 'symbolBoard', en: 'Symbol board (answer by tapping symbols)', ar: 'لوحة الرموز (الإجابة بلمس الرموز)' },
];

/** A short line of what is on, in both languages. */
export function settingsSummary(s: A11ySettings | null): Bi {
  if (!s) return { en: 'Not set', ar: 'غير مضبوط' };
  const on: Bi[] = [];
  if (s.textSize !== 100) on.push({ en: `Text ${s.textSize}%`, ar: `الخط ${s.textSize}%` });
  for (const f of A11Y_FIELDS) if (s[f.key]) on.push(f);
  if (s.extraWaitSeconds) on.push({ en: `Wait +${s.extraWaitSeconds}s`, ar: `انتظار +${s.extraWaitSeconds} ث` });
  if (!on.length) return { en: 'Nothing switched on', ar: 'لا شيء مفعّل' };
  return { en: on.map((x) => x.en).join(', '), ar: on.map((x) => x.ar).join('، ') };
}

export interface MyAccessibility {
  /** The server's switch is on. */
  enabled: boolean;
  uiLanguage: 'ar' | 'en';
  /** null: nothing set for this student. */
  settings: A11ySettings | null;
  source: 'student' | 'class' | 'none';
}

const OFF: MyAccessibility = { enabled: false, uiLanguage: 'en', settings: null, source: 'none' };
let current: MyAccessibility = OFF;
const listeners = new Set<(v: MyAccessibility) => void>();
const UI_LANG_EVENT = 'enara:ui-lang';

export function myAccessibility(): MyAccessibility {
  return current;
}

function publish(next: MyAccessibility) {
  current = next;
  applyToDocument(next);
  listeners.forEach((l) => l(next));
}

// What the page looks like: classes on <html> (accessibility.css) and the root font size (every rem scales with it). The page
// language and direction follow the screen language once the switch is on, so screen readers read Arabic with an Arabic voice.
const OWN_CLASSES = ['a11y-on', 'a11y-hc', 'a11y-rm'];
let before: { lang: string; dir: string; fontSize: string } | null = null;
export function applyToDocument(v: MyAccessibility, doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  if (!doc) return;
  const html = doc.documentElement;
  // Only a student with settings, while the switch is on: everyone else's page stays exactly as before.
  if (!v.enabled || !v.settings) {
    html.classList.remove(...OWN_CLASSES);
    delete html.dataset.a11yText;
    if (before) { html.lang = before.lang; html.dir = before.dir; html.style.fontSize = before.fontSize; before = null; }
    return;
  }
  before ??= { lang: html.lang, dir: html.dir, fontSize: html.style.fontSize };
  html.lang = v.uiLanguage;
  html.dir = v.uiLanguage === 'ar' ? 'rtl' : 'ltr';
  const s = v.settings;
  html.classList.add('a11y-on');
  html.classList.toggle('a11y-hc', s.highContrast);
  html.classList.toggle('a11y-rm', s.reduceMotion);
  html.style.fontSize = s.textSize !== 100 ? `${s.textSize}%` : before.fontSize;
  html.dataset.a11yText = String(s.textSize);
}

let languageListening = false;
function listenForLanguage() {
  if (languageListening || typeof window === 'undefined') return;
  languageListening = true;
  window.addEventListener(UI_LANG_EVENT, (e) => {
    const lang = (e as CustomEvent).detail === 'ar' ? 'ar' : 'en';
    if (current.enabled) publish({ ...current, uiLanguage: lang });
  });
}

/** Read the signed-in student's settings (students only). A 404 (switch off) or any error: off, the app as before. */
export async function loadMyAccessibility(): Promise<MyAccessibility> {
  listenForLanguage();
  try {
    const r = await apiRequest<MyAccessibility>('GET', '/api/me/accessibility');
    publish({ enabled: r?.enabled === true, uiLanguage: r?.uiLanguage === 'ar' ? 'ar' : 'en', settings: r?.settings ?? null, source: r?.source ?? 'none' });
  } catch {
    publish(OFF);
  }
  return current;
}

/** Signed out, or not a student: back to the page as it was. */
export function resetMyAccessibility(): void {
  if (current !== OFF) publish(OFF);
}

export function useMyAccessibility(): MyAccessibility {
  const [v, setV] = useState(current);
  useEffect(() => {
    listeners.add(setV);
    setV(current);
    return () => { listeners.delete(setV); };
  }, []);
  return v;
}

/** One setting in effect for the signed-in student (false / 0 while off or unset). */
export function useA11y(): A11ySettings | null {
  const v = useMyAccessibility();
  return v.enabled ? v.settings : null;
}

// ---- Read aloud: the device's own voice (browser speechSynthesis), as the kids app does.
const hasArabic = (t: string) => /[\u0600-\u06FF]/.test(t);
/** Speech typing language for a course: Arabic for an Arabic course while the accessibility switch is on, otherwise English
 * (the old fixed 'en-US'). */
export function speechLangFor(subject?: string | null, title?: string | null): string {
  if (!myAccessibility().enabled) return 'en-US';
  const words = `${subject ?? ''} ${title ?? ''}`;
  return /arabic|عرب|العربية/i.test(words) ? 'ar-EG' : 'en-US';
}

export function readAloud(text: string, lang?: 'ar' | 'en'): boolean {
  try {
    const synth = window.speechSynthesis;
    if (!synth || !text.trim()) return false;
    synth.cancel();
    const clean = text.replace(/<[^>]+>/g, ' ').replace(/[*_`#>[\]]/g, ' ').replace(/\s+/g, ' ').trim();
    const u = new SpeechSynthesisUtterance(clean);
    const arabic = lang ? lang === 'ar' : hasArabic(clean);
    u.lang = arabic ? 'ar-SA' : 'en-GB';
    const voice = synth.getVoices?.().find((x) => x.lang?.toLowerCase().startsWith(arabic ? 'ar' : 'en'));
    if (voice) u.voice = voice;
    u.rate = 0.95;
    synth.speak(u);
    return true;
  } catch {
    return false;
  }
}

// ---- Staff side (GET/PUT /api/accessibility).
export interface A11yOverview {
  canEdit: boolean;
  values: { textSize: TextSize[]; extraWaitSeconds: WaitSeconds[] };
  classes: { id: string; name: string; studentCount: number; settings: A11ySettings | null }[];
  students: {
    id: string; name: string; classIds: string[]; settings: A11ySettings | null;
    effective: { settings: A11ySettings | null; source: 'student' | 'class' | 'none' };
  }[];
}
export const fetchAccessibilityOverview = () => apiRequest<A11yOverview>('GET', '/api/accessibility');
export const saveStudentAccessibility = (id: string, settings: A11ySettings | null) =>
  apiRequest<{ id: string; settings: A11ySettings | null }>('PUT', `/api/accessibility/students/${encodeURIComponent(id)}`, { settings });
export const saveClassAccessibility = (id: string, settings: A11ySettings | null) =>
  apiRequest<{ id: string; settings: A11ySettings | null }>('PUT', `/api/accessibility/classes/${encodeURIComponent(id)}`, { settings });

// ---- Week 2: lesson pictures and their descriptions (staff; GET/POST/PUT/DELETE /api/accessibility/pictures...).
export interface StaffPicture { id: string; chapterId: string; url: string; description: string; source: '' | 'teacher' | 'ai'; missing: boolean; aiDrafted: boolean }
export interface PicturesOverview {
  canEdit: boolean;
  /** The picture-reading model is configured (else teachers write every description). */
  aiAvailable: boolean;
  /** Pictures with no description, in every class in reach. */
  missing: number;
  classes: { id: string; name: string; curriculumId: string; lessons: { id: string; title: string; pictures: StaffPicture[] }[] }[];
}
export const fetchLessonPictures = () => apiRequest<PicturesOverview>('GET', '/api/accessibility/pictures');
export function addLessonPicture(classId: string, lessonId: string, file: File, description: string) {
  const form = new FormData();
  form.append('picture', file);
  if (description.trim()) form.append('description', description.trim());
  return apiRequest<StaffPicture>('POST', `/api/accessibility/classes/${encodeURIComponent(classId)}/lessons/${encodeURIComponent(lessonId)}/pictures`, form);
}
export const savePictureDescription = (id: string, description: string) => apiRequest<StaffPicture>('PUT', `/api/accessibility/pictures/${encodeURIComponent(id)}`, { description });
export const draftPictureDescription = (id: string, lang: 'ar' | 'en') => apiRequest<StaffPicture>('POST', `/api/accessibility/pictures/${encodeURIComponent(id)}/draft`, { lang });
export const removeLessonPicture = (id: string) => apiRequest<void>('DELETE', `/api/accessibility/pictures/${encodeURIComponent(id)}`);

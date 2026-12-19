import React from 'react';
import {
  BookOpen, Car, Check, ChefHat, Clapperboard, Cpu, Dumbbell, FlaskConical, Gamepad2, Music, Palette, PawPrint, Plane, Rocket, Shirt, Trees, X,
} from 'lucide-react';
import { fetchMe, fetchMemoryProfile, saveMyUiLanguage, updateMemoryProfile } from '../services/apiService';

// Interest picker for learners (owner go, 19 Dec 2026; docs/lms/INTEREST_PICKER.md).
// A Reddit-style grid of icon cards: the learner picks 3 to 5 interests from the fixed list of learner memory phase 3
// (backend/src/models/LearnerMemory.ts INTERESTS; no free text, many learners are minors). Saved to the learner's own
// profile (PUT /api/learning/students/me/profile), the same record a parent or a school admin edits, so the tutor's brief
// ("Interests (for examples when it fits)") reads it whoever chose. Shown in the new-account product tour (ProductTour) and
// from the account menu ("My interests"), in the learner's screen language (uiLanguage: Arabic fusha right to left, or English).
// Hidden while the learnerProfile switch is off (the API answers 404).

export type PickerLang = 'ar' | 'en';
export const PICK_MIN = 3;
export const PICK_MAX = 5;

/** A football (lucide has none), drawn in lucide's style. */
const Football: React.FC<{ size?: number; className?: string }> = ({ size = 24, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
    <circle cx="12" cy="12" r="10" />
    <path d="m12 7 4 3-1.5 4.5h-5L8 10z" />
    <path d="M12 7V2.5M16 10l4.5-1.5M14.5 14.5l2.5 4M9.5 14.5 7 18.5M8 10 3.5 8.5" />
  </svg>
);

type Icon = React.FC<{ size?: number; className?: string }>;
export const INTEREST_INFO: Record<string, { en: string; ar: string; icon: Icon; tone: string }> = {
  animals: { en: 'Animals', ar: 'الحيوانات', icon: PawPrint, tone: 'bg-amber-100 text-amber-700' },
  football: { en: 'Football', ar: 'كرة القدم', icon: Football, tone: 'bg-emerald-100 text-emerald-700' },
  sports: { en: 'Sports', ar: 'الرياضة', icon: Dumbbell, tone: 'bg-orange-100 text-orange-700' },
  music: { en: 'Music', ar: 'الموسيقى', icon: Music, tone: 'bg-pink-100 text-pink-700' },
  art: { en: 'Art and drawing', ar: 'الرسم والفن', icon: Palette, tone: 'bg-fuchsia-100 text-fuchsia-700' },
  cooking: { en: 'Cooking', ar: 'الطبخ', icon: ChefHat, tone: 'bg-red-100 text-red-700' },
  games: { en: 'Games', ar: 'الألعاب', icon: Gamepad2, tone: 'bg-violet-100 text-violet-700' },
  science: { en: 'Science', ar: 'العلوم', icon: FlaskConical, tone: 'bg-teal-100 text-teal-700' },
  space: { en: 'Space', ar: 'الفضاء', icon: Rocket, tone: 'bg-indigo-100 text-indigo-700' },
  cars: { en: 'Cars', ar: 'السيارات', icon: Car, tone: 'bg-slate-200 text-slate-700' },
  travel: { en: 'Travel', ar: 'السفر', icon: Plane, tone: 'bg-sky-100 text-sky-700' },
  reading: { en: 'Reading', ar: 'القراءة', icon: BookOpen, tone: 'bg-yellow-100 text-yellow-800' },
  films: { en: 'Films', ar: 'الأفلام', icon: Clapperboard, tone: 'bg-rose-100 text-rose-700' },
  nature: { en: 'Nature', ar: 'الطبيعة', icon: Trees, tone: 'bg-lime-100 text-lime-800' },
  technology: { en: 'Technology', ar: 'التكنولوجيا', icon: Cpu, tone: 'bg-blue-100 text-blue-700' },
  fashion: { en: 'Fashion', ar: 'الأزياء', icon: Shirt, tone: 'bg-purple-100 text-purple-700' },
};
export const interestLabel = (code: string, lang: PickerLang) => INTEREST_INFO[code]?.[lang] ?? code.replace(/_/g, ' ');

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const num = (n: number, lang: PickerLang) => (lang === 'ar' ? String(n).replace(/\d/g, (d) => AR_DIGITS[Number(d)]) : String(n));

export const PICKER_TEXT = {
  en: {
    title: 'What do you like?',
    body: 'Pick 3 to 5. Your tutor will use them in examples and practice. You can change them any time from your account menu.',
    count: (n: number) => `${n} of 5 chosen`,
    need: (n: number) => `Pick ${n} more`,
    full: 'You can pick up to 5. Tap one to remove it.',
    save: 'Save', saving: 'Saving…', notNow: 'Not now', cancel: 'Cancel', skipTour: 'Skip tour', closeTour: 'Skip the tour',
    error: 'That did not save. Please try again.',
    menu: 'My interests', step: (a: number, b: number) => `${a} of ${b}`, switchTo: 'العربية',
  },
  ar: {
    title: 'ما الذي تحبه؟',
    body: 'اختر من ٣ إلى ٥ اهتمامات. سيستخدمها معلّمك الذكي في الأمثلة والتمارين، ويمكنك تغييرها في أي وقت من قائمة حسابك.',
    count: (n: number) => `اخترت ${num(n, 'ar')} من ٥`,
    need: (n: number) => `اختر ${num(n, 'ar')} أخرى`,
    full: 'يمكنك اختيار ٥ على الأكثر. اضغط على اهتمام لإلغائه.',
    save: 'حفظ', saving: 'جارٍ الحفظ…', notNow: 'ليس الآن', cancel: 'إلغاء', skipTour: 'تخطّي الجولة', closeTour: 'إغلاق هذه الجولة',
    error: 'لم يتم الحفظ. حاول مرة أخرى.',
    menu: 'اهتماماتي', step: (a: number, b: number) => `${num(a, 'ar')} من ${num(b, 'ar')}`, switchTo: 'English',
  },
};

// ---------- data: the learner's interests (null while loading or when the switch is off)
export type InterestsState = { chosen: string[]; options: string[] };
let cached: Promise<InterestsState | null> | null = null;
export function loadMyInterests(fresh = false): Promise<InterestsState | null> {
  if (!cached || fresh) {
    cached = fetchMemoryProfile('me')
      .then((p) => ({ chosen: p.interests ?? [], options: (p.options?.interests ?? []).filter((x) => x in INTEREST_INFO) }))
      .then((s) => (s.options.length ? s : null))
      .catch(() => null);
  }
  return cached;
}
export async function saveMyInterests(chosen: string[]): Promise<void> {
  await updateMemoryProfile('me', { interests: chosen });
  const prev = cached ? await cached : null;
  cached = Promise.resolve(prev ? { ...prev, chosen } : prev);
}

/** Whether this learner can pick interests (the learnerProfile switch is on). */
export function useInterestsAvailable(enabled: boolean): boolean {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => { if (enabled) loadMyInterests().then((s) => setOn(!!s)); }, [enabled]);
  return on;
}

// ---------- the learner's screen language (uiLanguage on the account), shared with the Assignments page's ع / EN button
const LANG_EVENT = 'enara:ui-lang';
export function useLearnerLang(): [PickerLang, () => void] {
  const [lang, setLang] = React.useState<PickerLang>(() => (document.documentElement.lang === 'ar' ? 'ar' : 'en'));
  React.useEffect(() => {
    let alive = true;
    fetchMe().then((m: any) => { if (alive && (m?.uiLanguage === 'ar' || m?.uiLanguage === 'en')) setLang(m.uiLanguage); }).catch(() => undefined);
    const on = (e: Event) => { const d = (e as CustomEvent).detail; if (d === 'ar' || d === 'en') setLang(d); };
    window.addEventListener(LANG_EVENT, on);
    return () => { alive = false; window.removeEventListener(LANG_EVENT, on); };
  }, []);
  const toggle = React.useCallback(() => {
    setLang((cur) => {
      const next: PickerLang = cur === 'ar' ? 'en' : 'ar';
      saveMyUiLanguage(next).catch(() => undefined);
      try { window.dispatchEvent(new CustomEvent(LANG_EVENT, { detail: next })); } catch { /* old browser */ }
      return next;
    });
  }, []);
  return [lang, toggle];
}

export const LangButton: React.FC<{ lang: PickerLang; onToggle: () => void }> = ({ lang, onToggle }) => (
  <button type="button" onClick={onToggle} data-testid="interests-lang" lang={lang === 'en' ? 'ar' : 'en'} aria-label={PICKER_TEXT[lang].switchTo}
    className="min-w-[40px] min-h-[32px] px-2.5 rounded-full border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">
    {lang === 'en' ? 'ع' : 'EN'}
  </button>
);

// ---------- the grid of cards
export const InterestGrid: React.FC<{ lang: PickerLang; options: string[]; chosen: string[]; onChange: (next: string[]) => void }> = ({ lang, options, chosen, onChange }) => {
  const full = chosen.length >= PICK_MAX;
  const toggle = (code: string) => {
    if (chosen.includes(code)) onChange(chosen.filter((c) => c !== code));
    else if (!full) onChange([...chosen, code]);
  };
  return (
    <div role="group" aria-label={PICKER_TEXT[lang].title} className="grid grid-cols-3 sm:grid-cols-4 gap-2" data-testid="interests-grid">
      {options.map((code) => {
        const info = INTEREST_INFO[code];
        const Icon = info?.icon;
        const on = chosen.includes(code);
        const blocked = full && !on;
        return (
          <button key={code} type="button" onClick={() => toggle(code)} aria-pressed={on} aria-disabled={blocked || undefined}
            data-testid="interest-option" data-code={code}
            className={`relative flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 px-1.5 py-2.5 min-h-[84px] text-center transition-colors motion-reduce:transition-none ${
              on ? 'border-[#0056D2] bg-blue-50' : blocked ? 'border-slate-100 bg-white opacity-50' : 'border-slate-200 bg-white hover:border-slate-300'}`}>
            {on && <span className="absolute top-1 end-1 w-5 h-5 rounded-full bg-[#0056D2] text-white flex items-center justify-center" aria-hidden="true"><Check size={13} strokeWidth={3} /></span>}
            {Icon && <span className={`w-9 h-9 rounded-full flex items-center justify-center ${info.tone}`} aria-hidden="true"><Icon size={19} /></span>}
            <span className="text-[13px] leading-tight font-semibold text-slate-800">{interestLabel(code, lang)}</span>
          </button>
        );
      })}
    </div>
  );
};

/** The line under the grid: how many are chosen, how many more, or that 5 is the most. */
export const PickerHint: React.FC<{ lang: PickerLang; n: number }> = ({ lang, n }) => {
  const t = PICKER_TEXT[lang];
  return (
    <p className="mt-2 text-xs text-slate-500" aria-live="polite" data-testid="interests-count">
      {t.count(n)}{n < PICK_MIN ? ` · ${t.need(PICK_MIN - n)}` : n >= PICK_MAX ? ` · ${t.full}` : ''}
    </p>
  );
};

// ---------- "My interests" from the account menu
const OPEN_EVENT = 'enara:edit-interests';
export const openInterests = () => window.dispatchEvent(new Event(OPEN_EVENT));

export const InterestsDialog: React.FC = () => {
  const [open, setOpen] = React.useState(false);
  const [state, setState] = React.useState<InterestsState | null>(null);
  const [chosen, setChosen] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);
  const [lang, toggleLang] = useLearnerLang();
  const cardRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const on = () => {
      setError(false);
      loadMyInterests(true).then((s) => { setState(s); setChosen(s?.chosen ?? []); setOpen(!!s); });
    };
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, []);
  React.useEffect(() => {
    if (!open) return;
    cardRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open || !state) return null;
  const t = PICKER_TEXT[lang];
  const ok = chosen.length >= PICK_MIN && chosen.length <= PICK_MAX;
  const save = async () => {
    setBusy(true); setError(false);
    try { await saveMyInterests(chosen); setOpen(false); } catch { setError(true); } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[210] flex items-center justify-center p-3 bg-[#071530]/55">
      <div ref={cardRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="interests-title" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}
        data-testid="interests-dialog" className="w-full max-w-[560px] max-h-[92vh] overflow-y-auto bg-white rounded-2xl shadow-2xl p-5 outline-none">
        <div className="flex items-start justify-between gap-3">
          <h2 id="interests-title" className="text-lg font-bold text-slate-900">{t.title}</h2>
          <div className="flex items-center gap-2">
            <LangButton lang={lang} onToggle={toggleLang} />
            <button type="button" onClick={() => setOpen(false)} aria-label={t.cancel} className="p-1 text-slate-400 hover:text-slate-700"><X size={18} /></button>
          </div>
        </div>
        <p className="mt-1 mb-3 text-sm text-slate-600 leading-relaxed">{t.body}</p>
        <InterestGrid lang={lang} options={state.options} chosen={chosen} onChange={(next) => { setChosen(next); setError(false); }} />
        <PickerHint lang={lang} n={chosen.length} />
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{t.error}</p>}
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" onClick={() => setOpen(false)} className="px-3 py-2 text-sm font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50">{t.cancel}</button>
          <button type="button" onClick={save} disabled={!ok || busy} data-testid="interests-save"
            className="px-4 py-2 text-sm font-semibold rounded-lg bg-[#0056D2] text-white hover:bg-[#0049b3] disabled:opacity-40 disabled:cursor-not-allowed">{busy ? t.saving : t.save}</button>
        </div>
      </div>
    </div>
  );
};

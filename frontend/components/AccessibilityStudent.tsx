import React from 'react';
import { Lock, Volume2 } from 'lucide-react';
import { readAloud, settingsSummary, useA11y, useMyAccessibility } from '../services/accessibility';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; LMS_ACCESSIBILITY_ENABLED). The student's side: what their teacher set,
// locked (never a control to change it), and the device-voice "Read aloud" button. Nothing renders while the switch is off or
// nothing is set for this student.

/** "Accessibility: set by your teacher", in both languages, with what is switched on. A thin bar above the student's pages, in
 * both designs; the list of what is on opens under it. Locked: no control here changes anything. */
export const MyAccessibilityNote: React.FC = () => {
  const mine = useMyAccessibility();
  if (!mine.enabled || !mine.settings) return null;
  const what = settingsSummary(mine.settings);
  return (
    <details className="shrink-0 bg-sky-50 border-b border-sky-200 px-4 sm:px-8 py-1.5 text-xs text-slate-700" role="note" data-testid="a11y-student-note">
      <summary className="cursor-pointer font-semibold text-slate-800 flex items-center gap-1.5 flex-wrap">
        <Lock size={12} aria-hidden="true" />
        <span lang="en">Accessibility: set by your teacher</span>
        <span aria-hidden="true">·</span>
        <span lang="ar" dir="rtl">إمكانية الوصول: يضبطها معلّمك</span>
      </summary>
      <div className="mt-1 space-y-0.5">
        <p lang="en">{what.en}</p>
        <p lang="ar" dir="rtl">{what.ar}</p>
        <p lang="en" className="text-slate-500">These are switched on and locked. Ask your teacher for a change.</p>
        <p lang="ar" dir="rtl" className="text-slate-500">هذه الإعدادات مفعّلة ومقفلة. اطلب من معلّمك إذا أردت تغييرها.</p>
      </div>
    </details>
  );
};

/** A small "Read aloud" button (the device's own voice). Shown only when the student's settings have Read aloud on. */
export const ReadAloudButton: React.FC<{ text: string | (() => string); lang?: 'ar' | 'en'; className?: string }> = ({ text, lang, className }) => {
  const a11y = useA11y();
  if (!a11y?.readAloud) return null;
  return (
    <button type="button" data-testid="a11y-read-aloud" onClick={() => readAloud(typeof text === 'function' ? text() : text, lang)}
      className={className ?? 'inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50'}
      aria-label="Read aloud · اقرأ بصوت عالٍ">
      <Volume2 size={14} aria-hidden="true" /> <span lang="en">Read aloud</span> <span aria-hidden="true">·</span> <span lang="ar">اقرأ</span>
    </button>
  );
};

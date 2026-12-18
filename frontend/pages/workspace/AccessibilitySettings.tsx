import React, { useEffect, useMemo, useState } from 'react';
import { Accessibility, Loader2, Lock, School, UserRound } from 'lucide-react';
import {
  A11Y_FIELDS as FIELDS, applyPreset, fetchAccessibilityOverview, NO_SETTINGS, settingsSummary as summary, PRESETS, saveClassAccessibility, saveStudentAccessibility, TEXT_SIZES, WAIT_SECONDS,
  type A11yOverview, type A11ySettings, type PresetId,
} from '../../services/accessibility';
import { toast } from '../../services/toastService';

// Accessibility week 1 (docs/accessibility/WEEK1_NOTES.md; LMS_ACCESSIBILITY_ENABLED). The director (workspace admin) and teachers
// choose a student's accessibility settings, for one student or a whole class; the student never sets them. Presets (Sight,
// Hearing, Speech) only fill the fields. A student's own settings replace their class's as a whole. The academic manager reads only.
// Every text is in English and Arabic.

type Bi = { en: string; ar: string };
const T = {
  title: { en: 'Accessibility', ar: 'إمكانية الوصول' },
  intro: {
    en: 'Choose how ENARA works for a student who needs it: larger text, high contrast, captions, typing instead of speaking and more. Set it for one student, or for a whole class.',
    ar: 'اختر كيف تعمل إنارة للطالب الذي يحتاج ذلك: خط أكبر، تباين عالٍ، ترجمة نصية، الكتابة بدل الكلام وغير ذلك. اضبطها لطالب واحد أو لفصل كامل.',
  },
  locked: {
    en: 'The student sees these switched on and locked, and can ask the teacher for a change.',
    ar: 'يرى الطالب هذه الإعدادات مفعّلة ومقفلة، ويمكنه أن يطلب من المعلّم تغييرها.',
  },
  rule: {
    en: "A student's own settings replace their class's settings as a whole. A student in several classes gets the most support from each.",
    ar: 'إعدادات الطالب الخاصة تحلّ محلّ إعدادات فصله بالكامل. الطالب في أكثر من فصل يحصل على أكبر دعم من كل فصل.',
  },
  readOnly: { en: 'Read-only view.', ar: 'للعرض فقط.' },
  classes: { en: 'Classes', ar: 'الفصول' },
  students: { en: 'Students', ar: 'الطلاب' },
  none: { en: 'Not set', ar: 'غير مضبوط' },
  fromClass: { en: 'From class', ar: 'من الفصل' },
  own: { en: 'Own settings', ar: 'إعدادات خاصة' },
  edit: { en: 'Set', ar: 'اضبط' },
  presets: { en: 'Presets', ar: 'إعدادات جاهزة' },
  textSize: { en: 'Text size', ar: 'حجم الخط' },
  wait: { en: 'Extra wait before the turn ends (live call)', ar: 'وقت انتظار إضافي قبل انتهاء الدور (الحصة المباشرة)' },
  seconds: { en: 'seconds', ar: 'ثوانٍ' },
  saveStudent: { en: 'Save for student', ar: 'حفظ للطالب' },
  saveClass: { en: 'Save for class', ar: 'حفظ للفصل' },
  clear: { en: 'Clear', ar: 'مسح' },
  cancel: { en: 'Close', ar: 'إغلاق' },
  saved: { en: 'Saved', ar: 'تم الحفظ' },
  noClasses: { en: 'No classes yet.', ar: 'لا توجد فصول بعد.' },
  noStudents: { en: 'No students yet.', ar: 'لا يوجد طلاب بعد.' },
} satisfies Record<string, Bi>;


const Both: React.FC<{ t: Bi; className?: string }> = ({ t, className }) => (
  <span className={className}><span lang="en">{t.en}</span> <span className="text-slate-400" aria-hidden="true">·</span> <span lang="ar" dir="rtl">{t.ar}</span></span>
);

type Target = { kind: 'student' | 'class'; id: string; name: string; settings: A11ySettings | null };

export const AccessibilityEditor: React.FC<{ target: Target; busy: boolean; onSave: (s: A11ySettings | null) => void; onClose: () => void }> = ({ target, busy, onSave, onClose }) => {
  const [draft, setDraft] = useState<A11ySettings>(target.settings ?? NO_SETTINGS);
  useEffect(() => setDraft(target.settings ?? NO_SETTINGS), [target]);
  const set = <K extends keyof A11ySettings>(k: K, v: A11ySettings[K]) => setDraft((d) => ({ ...d, [k]: v }));
  return (
    <section className="border border-teal-200 bg-white rounded-xl p-4 space-y-4" aria-label={`Accessibility for ${target.name}`} data-testid="a11y-editor">
      <h2 className="text-lg font-bold text-slate-900">{target.name}</h2>
      <div>
        <p className="text-sm font-semibold text-slate-700 mb-2"><Both t={T.presets} /></p>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(PRESETS) as PresetId[]).map((p) => (
            <button key={p} type="button" data-testid={`a11y-preset-${p}`} disabled={busy} onClick={() => setDraft((d) => applyPreset(d, p))}
              className="px-3 py-2 rounded-lg border border-teal-600 text-teal-800 text-sm font-semibold hover:bg-teal-50">
              <Both t={PRESETS[p]} />
            </button>
          ))}
        </div>
      </div>
      <fieldset>
        <legend className="text-sm font-semibold text-slate-700 mb-2"><Both t={T.textSize} /></legend>
        <div className="flex gap-4">
          {TEXT_SIZES.map((n) => (
            <label key={n} className="flex items-center gap-2 text-sm">
              <input type="radio" name="a11y-text-size" value={n} checked={draft.textSize === n} disabled={busy} onChange={() => set('textSize', n)} aria-label={`Text size ${n}%`} />
              {n}%
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid sm:grid-cols-2 gap-2">
        {FIELDS.map((f) => (
          <label key={f.key} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" data-testid={`a11y-field-${f.key}`} checked={draft[f.key]} disabled={busy} onChange={(e) => set(f.key, e.target.checked)} aria-label={f.en} />
            <Both t={f} />
          </label>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <Both t={T.wait} />
        <select className="rounded-lg border border-slate-300 px-2 py-1 bg-white" value={draft.extraWaitSeconds} disabled={busy} data-testid="a11y-wait"
          onChange={(e) => set('extraWaitSeconds', Number(e.target.value) as A11ySettings['extraWaitSeconds'])} aria-label="Extra wait seconds">
          {WAIT_SECONDS.map((n) => <option key={n} value={n}>{n} {T.seconds.en} · {T.seconds.ar}</option>)}
        </select>
      </label>
      <p className="text-sm text-slate-600 flex items-start gap-2" role="note"><Lock size={16} className="mt-0.5 shrink-0" aria-hidden="true" /><Both t={T.locked} /></p>
      <div className="flex flex-wrap gap-2">
        <button type="button" data-testid="a11y-save" disabled={busy} onClick={() => onSave(draft)} className="px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold disabled:opacity-50">
          {busy ? <Loader2 size={16} className="animate-spin inline" aria-hidden="true" /> : null} <Both t={target.kind === 'student' ? T.saveStudent : T.saveClass} />
        </button>
        {target.settings && (
          <button type="button" data-testid="a11y-clear" disabled={busy} onClick={() => onSave(null)} className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold">
            <Both t={T.clear} />
          </button>
        )}
        <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-300 text-sm"><Both t={T.cancel} /></button>
      </div>
    </section>
  );
};

export const AccessibilitySettings: React.FC = () => {
  const [data, setData] = useState<A11yOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const load = () => fetchAccessibilityOverview().then((d) => { setData(d); setError(null); }).catch((e) => setError(e?.message || 'Could not load'));
  useEffect(() => { void load(); }, []);
  const className = useMemo(() => new Map((data?.classes ?? []).map((c) => [c.id, c.name])), [data]);

  const save = async (settings: A11ySettings | null) => {
    if (!target) return;
    setBusy(true);
    try {
      if (target.kind === 'student') await saveStudentAccessibility(target.id, settings);
      else await saveClassAccessibility(target.id, settings);
      toast.success(T.saved.en, T.saved.ar);
      setTarget(null);
      await load();
    } catch (e) {
      toast.error('Could not save · تعذّر الحفظ', (e as Error)?.message || '');
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="p-8 text-red-700" role="alert">{error}</div>;
  if (!data) return <div className="p-8 text-slate-500"><Loader2 className="animate-spin inline" size={18} aria-hidden="true" /> Loading… · جارٍ التحميل…</div>;
  const editable = data.canEdit;
  return (
    <div className="p-4 sm:p-8 max-w-5xl space-y-6" data-testid="a11y-page">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2"><Accessibility aria-hidden="true" /> <Both t={T.title} /></h1>
        <p className="text-sm text-slate-600" lang="en">{T.intro.en}</p>
        <p className="text-sm text-slate-600" lang="ar" dir="rtl">{T.intro.ar}</p>
        <p className="text-sm text-slate-600" lang="en">{T.rule.en}</p>
        <p className="text-sm text-slate-600" lang="ar" dir="rtl">{T.rule.ar}</p>
        <p className="text-sm font-semibold text-slate-700 flex items-start gap-2" role="note" data-testid="a11y-locked-line"><Lock size={16} className="mt-0.5 shrink-0" aria-hidden="true" /><Both t={T.locked} /></p>
        {!editable && <p className="text-sm text-slate-500" role="note"><Both t={T.readOnly} /></p>}
      </header>

      {target && editable && <AccessibilityEditor target={target} busy={busy} onSave={save} onClose={() => setTarget(null)} />}

      <section>
        <h2 className="text-lg font-bold text-slate-900 mb-2 flex items-center gap-2"><School size={18} aria-hidden="true" /> <Both t={T.classes} /></h2>
        <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
          <table className="w-full text-sm">
            <caption className="sr-only">Accessibility per class</caption>
            <tbody>
              {data.classes.map((c) => (
                <tr key={c.id} className="border-t border-slate-100" data-testid="a11y-class-row" data-id={c.id}>
                  <td className="p-3 font-medium">{c.name}</td>
                  <td className="p-3 text-slate-500">{c.studentCount}</td>
                  <td className="p-3"><Both t={summary(c.settings)} /></td>
                  <td className="p-3 text-right">
                    {editable && <button type="button" className="px-3 py-1 rounded-lg border border-teal-600 text-teal-800 text-sm font-semibold" data-testid={`a11y-edit-class-${c.id}`}
                      aria-label={`Set accessibility for class ${c.name}`} onClick={() => setTarget({ kind: 'class', id: c.id, name: c.name, settings: c.settings })}><Both t={T.edit} /></button>}
                  </td>
                </tr>
              ))}
              {!data.classes.length && <tr><td className="p-3 text-slate-500"><Both t={T.noClasses} /></td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-bold text-slate-900 mb-2 flex items-center gap-2"><UserRound size={18} aria-hidden="true" /> <Both t={T.students} /></h2>
        <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
          <table className="w-full text-sm">
            <caption className="sr-only">Accessibility per student: the settings in effect and where they come from</caption>
            <tbody>
              {data.students.map((s) => (
                <tr key={s.id} className="border-t border-slate-100" data-testid="a11y-student-row" data-id={s.id}>
                  <td className="p-3 font-medium">{s.name}</td>
                  <td className="p-3 text-slate-500">{s.classIds.map((id) => className.get(id)).filter(Boolean).join(', ') || '—'}</td>
                  <td className="p-3">
                    <Both t={summary(s.effective.settings)} />
                    {s.effective.source !== 'none' && <span className="block text-xs text-slate-500"><Both t={s.effective.source === 'student' ? T.own : T.fromClass} /></span>}
                  </td>
                  <td className="p-3 text-right">
                    {editable && <button type="button" className="px-3 py-1 rounded-lg border border-teal-600 text-teal-800 text-sm font-semibold" data-testid={`a11y-edit-student-${s.id}`}
                      aria-label={`Set accessibility for ${s.name}`} onClick={() => setTarget({ kind: 'student', id: s.id, name: s.name, settings: s.settings ?? s.effective.settings })}><Both t={T.edit} /></button>}
                  </td>
                </tr>
              ))}
              {!data.students.length && <tr><td className="p-3 text-slate-500"><Both t={T.noStudents} /></td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

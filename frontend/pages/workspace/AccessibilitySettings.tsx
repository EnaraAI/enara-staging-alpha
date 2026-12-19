import React, { useEffect, useMemo, useState } from 'react';
import { Accessibility, AlertTriangle, ImagePlus, Loader2, Lock, School, Sparkles, Trash2, UserRound } from 'lucide-react';
import {
  A11Y_FIELDS as FIELDS, addLessonPicture, applyPreset, draftPictureDescription, fetchAccessibilityOverview, fetchLessonPictures, NO_SETTINGS, removeLessonPicture,
  savePictureDescription, settingsSummary as summary, PRESETS, saveClassAccessibility, saveStudentAccessibility, TEXT_SIZES, WAIT_SECONDS,
  type A11yOverview, type A11ySettings, type PicturesOverview, type PresetId, type StaffPicture,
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
  // Week 2: lesson pictures.
  pictures: { en: 'Lesson pictures and their descriptions', ar: 'صور الدروس ووصفها' },
  picturesIntro: {
    en: 'Every lesson picture needs a description: screen readers and Read aloud use it, and a student with "picture descriptions" on sees it under the picture. Write it, or let the AI draft it once and then check it.',
    ar: 'كل صورة في الدرس تحتاج وصفًا: يستخدمه قارئ الشاشة والقراءة بصوت عالٍ، ويراه تحت الصورة الطالب الذي فُعّل له "وصف الصور". اكتبه، أو دع الذكاء الاصطناعي يكتب مسودة مرة واحدة ثم راجعها.',
  },
  missing: { en: 'pictures have no description', ar: 'صور بلا وصف' },
  allDescribed: { en: 'Every picture has a description.', ar: 'كل الصور لها وصف.' },
  noDescription: { en: 'No description', ar: 'بلا وصف' },
  byAi: { en: 'AI draft: check it', ar: 'مسودة من الذكاء الاصطناعي: راجعها' },
  class: { en: 'Class', ar: 'الفصل' },
  description: { en: 'Description', ar: 'الوصف' },
  saveDescription: { en: 'Save description', ar: 'حفظ الوصف' },
  draft: { en: 'Draft with AI', ar: 'مسودة بالذكاء الاصطناعي' },
  draftLang: { en: 'in', ar: 'بـ' },
  aiOff: { en: 'AI drafting is not available on this server: write the description.', ar: 'كتابة المسودة بالذكاء الاصطناعي غير متاحة على هذا الخادم: اكتب الوصف.' },
  aiOnce: { en: 'The AI describes a picture once; after that, edit the text.', ar: 'يصف الذكاء الاصطناعي الصورة مرة واحدة؛ بعدها عدّل النص.' },
  addPicture: { en: 'Add a picture', ar: 'أضف صورة' },
  pictureFile: { en: 'Picture (PNG, JPG or WebP, up to 2 MB)', ar: 'الصورة (PNG أو JPG أو WebP، حتى 2 ميغابايت)' },
  remove: { en: 'Remove', ar: 'إزالة' },
  noPictures: { en: 'No pictures in this lesson.', ar: 'لا صور في هذا الدرس.' },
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

      <LessonPicturesSection />
    </div>
  );
};

/** Week 2 (docs/accessibility/WEEK2_NOTES.md): each class's lessons, their pictures, and each picture's description. Pictures with no
 * description are flagged. The AI draft goes to the model once per picture (the server refuses a second time). */
const PictureRow: React.FC<{ pic: StaffPicture; editable: boolean; aiAvailable: boolean; onChanged: () => void }> = ({ pic, editable, aiAvailable, onChanged }) => {
  const [text, setText] = useState(pic.description);
  const [busy, setBusy] = useState<'' | 'save' | 'draft' | 'remove'>('');
  const [lang, setLang] = useState<'ar' | 'en'>('ar');
  useEffect(() => setText(pic.description), [pic.description]);
  const act = async (kind: 'save' | 'draft' | 'remove') => {
    setBusy(kind);
    try {
      if (kind === 'save') await savePictureDescription(pic.id, text);
      else if (kind === 'draft') await draftPictureDescription(pic.id, lang);
      else await removeLessonPicture(pic.id);
      toast.success(T.saved.en, T.saved.ar);
      onChanged();
    } catch (e) {
      toast.error('Could not save · تعذّر الحفظ', (e as Error)?.message || '');
    } finally {
      setBusy('');
    }
  };
  const canDraft = editable && aiAvailable && !pic.description && !pic.aiDrafted;
  return (
    <li className="flex flex-col sm:flex-row gap-3 border-t border-slate-100 pt-3" data-testid="a11y-picture-row" data-id={pic.id}>
      <img src={pic.url} alt={pic.description || T.noDescription.en} className="w-40 h-28 object-contain rounded border border-slate-200 bg-slate-50 shrink-0" />
      <div className="flex-1 space-y-2">
        {pic.missing ? (
          <p className="inline-flex items-center gap-1 text-xs font-bold text-amber-900 bg-amber-100 rounded px-2 py-0.5" data-testid={`a11y-picture-missing-${pic.id}`}>
            <AlertTriangle size={12} aria-hidden="true" /> <Both t={T.noDescription} />
          </p>
        ) : pic.source === 'ai' ? (
          <p className="inline-flex items-center gap-1 text-xs font-semibold text-sky-900 bg-sky-100 rounded px-2 py-0.5"><Sparkles size={12} aria-hidden="true" /> <Both t={T.byAi} /></p>
        ) : null}
        <label className="block text-sm">
          <span className="sr-only">{T.description.en}</span>
          <textarea data-testid={`a11y-picture-desc-${pic.id}`} rows={2} maxLength={600} dir="auto" value={text} disabled={!editable || !!busy}
            onChange={(e) => setText(e.target.value)} aria-label={`${T.description.en} · ${T.description.ar}`}
            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
        </label>
        {editable && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" data-testid={`a11y-picture-save-${pic.id}`} disabled={!!busy || text.trim() === pic.description} onClick={() => act('save')}
              className="px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-semibold disabled:opacity-50"><Both t={T.saveDescription} /></button>
            <span className="inline-flex items-center gap-1">
              <button type="button" data-testid={`a11y-picture-draft-${pic.id}`} disabled={!!busy || !canDraft} onClick={() => act('draft')}
                title={!aiAvailable ? T.aiOff.en : T.aiOnce.en}
                className="px-3 py-1.5 rounded-lg border border-sky-700 text-sky-900 text-xs font-semibold disabled:opacity-40 inline-flex items-center gap-1">
                {busy === 'draft' ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Sparkles size={12} aria-hidden="true" />} <Both t={T.draft} />
              </button>
              <select aria-label="Draft language · لغة المسودة" value={lang} onChange={(e) => setLang(e.target.value === 'en' ? 'en' : 'ar')} disabled={!canDraft || !!busy}
                className="rounded-lg border border-slate-300 text-xs px-1 py-1.5 bg-white">
                <option value="ar">العربية</option>
                <option value="en">English</option>
              </select>
            </span>
            <button type="button" data-testid={`a11y-picture-remove-${pic.id}`} disabled={!!busy} onClick={() => act('remove')}
              className="ms-auto px-2 py-1.5 rounded-lg border border-slate-300 text-xs inline-flex items-center gap-1"><Trash2 size={12} aria-hidden="true" /> <Both t={T.remove} /></button>
          </div>
        )}
        {editable && !aiAvailable && <p className="text-xs text-slate-500"><Both t={T.aiOff} /></p>}
      </div>
    </li>
  );
};

const AddPicture: React.FC<{ classId: string; lessonId: string; onAdded: () => void }> = ({ classId, lessonId, onAdded }) => {
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(0);
  const add = async () => {
    if (!file) return;
    setBusy(true);
    try {
      await addLessonPicture(classId, lessonId, file, text);
      toast.success(T.saved.en, T.saved.ar);
      setFile(null); setText(''); setKey((k) => k + 1);
      onAdded();
    } catch (e) {
      toast.error('Could not add · تعذّرت الإضافة', (e as Error)?.message || '');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-dashed border-slate-200">
      <label className="text-xs">
        <span className="block text-slate-600 mb-1"><Both t={T.pictureFile} /></span>
        <input key={key} type="file" accept="image/png,image/jpeg,image/webp" data-testid={`a11y-picture-file-${lessonId}`} disabled={busy}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-xs" />
      </label>
      <input type="text" dir="auto" maxLength={600} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} data-testid={`a11y-picture-newdesc-${lessonId}`}
        placeholder={`${T.description.en} · ${T.description.ar}`} aria-label={`${T.description.en} · ${T.description.ar}`}
        className="flex-1 min-w-48 rounded-lg border border-slate-300 px-2 py-1.5 text-sm" />
      <button type="button" data-testid={`a11y-picture-add-${lessonId}`} disabled={!file || busy} onClick={add}
        className="px-3 py-1.5 rounded-lg border border-teal-700 text-teal-800 text-xs font-semibold disabled:opacity-50 inline-flex items-center gap-1">
        <ImagePlus size={14} aria-hidden="true" /> <Both t={T.addPicture} />
      </button>
    </div>
  );
};

export const LessonPicturesSection: React.FC = () => {
  const [data, setData] = useState<PicturesOverview | null>(null);
  const [classId, setClassId] = useState('');
  const load = () => fetchLessonPictures().then((d) => { setData(d); setClassId((c) => c || d.classes[0]?.id || ''); }).catch(() => setData(null));
  useEffect(() => { void load(); }, []);
  if (!data) return null;
  const cls = data.classes.find((c) => c.id === classId);
  return (
    <section data-testid="a11y-pictures" className="space-y-3">
      <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2"><ImagePlus size={18} aria-hidden="true" /> <Both t={T.pictures} /></h2>
      <p className="text-sm text-slate-600" lang="en">{T.picturesIntro.en}</p>
      <p className="text-sm text-slate-600" lang="ar" dir="rtl">{T.picturesIntro.ar}</p>
      {data.missing > 0 ? (
        <p className="text-sm font-bold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex items-center gap-2" role="status" data-testid="a11y-pictures-missing">
          <AlertTriangle size={16} aria-hidden="true" /> {data.missing} <Both t={T.missing} />
        </p>
      ) : (
        <p className="text-sm text-emerald-800" role="status" data-testid="a11y-pictures-missing" data-count="0"><Both t={T.allDescribed} /></p>
      )}
      {data.classes.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <Both t={T.class} />
          <select data-testid="a11y-pictures-class" value={classId} onChange={(e) => setClassId(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1 bg-white">
            {data.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      {cls?.lessons.map((l) => (
        <div key={l.id} className="border border-slate-200 rounded-xl bg-white p-3 space-y-2" data-testid="a11y-pictures-lesson" data-id={l.id}>
          <h3 className="font-semibold text-slate-900">{l.title}</h3>
          {l.pictures.length ? (
            <ul className="space-y-3">{l.pictures.map((p) => <PictureRow key={p.id} pic={p} editable={data.canEdit} aiAvailable={data.aiAvailable} onChanged={load} />)}</ul>
          ) : <p className="text-xs text-slate-500"><Both t={T.noPictures} /></p>}
          {data.canEdit && <AddPicture classId={cls.id} lessonId={l.id} onAdded={load} />}
        </div>
      ))}
    </section>
  );
};

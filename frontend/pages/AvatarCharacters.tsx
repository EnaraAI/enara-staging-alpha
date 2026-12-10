import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Circle, Loader2, RefreshCw, Upload, XCircle } from 'lucide-react';
import { ApiError, apiRequest, apiUrl, getToken } from '../services/apiService';
import { LangSwitch, initialLang, type Lang } from './LmsSchoolStatus';
import { SparkPageHeader } from '../components/spark/Cards';
import { useUiDesign } from '../services/useUiDesign';

// Avatar characters / شخصيات الأفاتار (CONTRACT_AVATAR_FACTORY.md): an admin uploads one photo, a name, a language and a voice; the
// avatar factory builds the character in six steps. This page shows each step with its picture, the preview video, a publish switch
// and retry. Admins only: the menu item is shown to admins, and the server refuses everyone else (/api/admin/avatar-characters).
// While a build runs the page asks for its status every few seconds.

type StepState = 'pending' | 'running' | 'ok' | 'failed';
export type Step = { key: string; label_ar: string; label_en: string; state: StepState; message_ar?: string; message_en?: string; image?: string; started_at?: string | null; ended_at?: string | null };
export type Character = { id: string; name: string; lang: string; voice_id: string; state: string; published: boolean; created_at?: string; cost_usd?: number; steps?: Step[]; preview?: string };
export type Voice = { voice_id: string; label_ar: string; label_en: string; gender?: string; age?: string; langs?: string[] };

export const POLL_MS = 4000;
const MAX_BYTES = 15 * 1024 * 1024;
const BASE = '/api/admin/avatar-characters';

const TEXT = {
  en: {
    title: 'Avatar characters',
    intro: 'Upload one clear, front-facing photo. The factory builds the character step by step (about 30 to 45 minutes) and opens it to teachers when every check passes.',
    notConfigured: 'The avatar factory is not connected yet.',
    notConfiguredHelp: 'Characters can be added once the server has the factory’s address and key. Nothing else is needed on this page.',
    newChar: 'New character', photo: 'Photo (jpg or png, up to 15 MB)', name: 'Character name', lang: 'Language', voice: 'Voice', create: 'Upload and build', creating: 'Uploading…',
    langs: { ar: 'Arabic', en: 'English', both: 'Arabic and English' } as Record<string, string>,
    chooseVoice: 'Choose a voice', badType: 'The photo must be a jpg or png image.', tooBig: 'The photo is larger than 15 MB.', needAll: 'Add a photo, a name and a voice.',
    started: 'Upload received. The build has started.',
    list: 'Characters', none: 'No characters yet.', open: 'Open', cost: 'Cost', created: 'Added',
    states: { queued: 'Waiting to start', running: 'Building', building: 'Building', ready: 'Ready', failed: 'Stopped at a step' } as Record<string, string>,
    stepStates: { pending: 'Not started', running: 'Running', ok: 'Passed', failed: 'Failed' } as Record<string, string>,
    steps: 'Steps', preview: 'Preview video', published: 'Open to teachers', publishHelp: 'Teachers can choose this character only while it is open.',
    publishBlocked: 'It can be opened once every step has passed.', retry: 'Retry from the failed step', retrying: 'Retrying…', retried: 'Retrying from the failed step.',
    nowPublished: 'Now open to teachers.', nowUnpublished: 'Closed: teachers no longer see this character.', back: 'All characters',
    live: 'Updating every few seconds while it builds.', failed: 'Something went wrong. Try again.', loading: 'Loading…', picture: (l: string) => `Picture: ${l}`, enlarge: (l: string) => `Open the picture full size: ${l}`, close: 'Close', newTab: 'Open in a new tab',
  },
  ar: {
    title: 'شخصيات الأفاتار',
    intro: 'ارفع صورة واحدة واضحة والوجه من الأمام. يبني المصنع الشخصية خطوة بخطوة (من 30 إلى 45 دقيقة تقريبًا) ويفتحها للمعلمين عندما تنجح كل الفحوصات.',
    notConfigured: 'مصنع الأفاتار غير متصل بعد.',
    notConfiguredHelp: 'يمكن إضافة الشخصيات بعد ضبط عنوان المصنع ومفتاحه على الخادم. لا يلزم شيء آخر في هذه الصفحة.',
    newChar: 'شخصية جديدة', photo: 'الصورة (jpg أو png، حتى 15 ميجابايت)', name: 'اسم الشخصية', lang: 'اللغة', voice: 'الصوت', create: 'رفع وبناء', creating: 'جارٍ الرفع…',
    langs: { ar: 'العربية', en: 'الإنجليزية', both: 'العربية والإنجليزية' } as Record<string, string>,
    chooseVoice: 'اختر صوتًا', badType: 'يجب أن تكون الصورة jpg أو png.', tooBig: 'حجم الصورة أكبر من 15 ميجابايت.', needAll: 'أضف صورة واسمًا وصوتًا.',
    started: 'تم استلام الصورة وبدأ البناء.',
    list: 'الشخصيات', none: 'لا توجد شخصيات بعد.', open: 'فتح', cost: 'التكلفة', created: 'أُضيفت',
    states: { queued: 'بانتظار البدء', running: 'جارٍ البناء', building: 'جارٍ البناء', ready: 'جاهزة', failed: 'توقفت عند خطوة' } as Record<string, string>,
    stepStates: { pending: 'لم تبدأ', running: 'جارية', ok: 'نجحت', failed: 'فشلت' } as Record<string, string>,
    steps: 'الخطوات', preview: 'فيديو التجربة', published: 'مفتوحة للمعلمين', publishHelp: 'يمكن للمعلمين اختيار هذه الشخصية فقط وهي مفتوحة.',
    publishBlocked: 'يمكن فتحها بعد نجاح كل الخطوات.', retry: 'إعادة من الخطوة التي فشلت', retrying: 'جارٍ الإعادة…', retried: 'تجري الإعادة من الخطوة التي فشلت.',
    nowPublished: 'أصبحت مفتوحة للمعلمين.', nowUnpublished: 'أُغلقت: لن يراها المعلمون بعد الآن.', back: 'كل الشخصيات',
    live: 'تتحدث الحالة كل بضع ثوانٍ أثناء البناء.', failed: 'حدث خطأ. حاول مرة أخرى.', loading: 'جارٍ التحميل…', picture: (l: string) => `صورة: ${l}`, enlarge: (l: string) => `فتح الصورة بالحجم الكامل: ${l}`, close: 'إغلاق', newTab: 'فتح في تبويب جديد',
  },
};
type T = (typeof TEXT)['en'];
// A note shown under the title: one of the page's own messages (follows the language switch) or the server's words.
type Note = { k: 'started' | 'retried' | 'nowPublished' | 'nowUnpublished' } | { raw: string };
const noteText = (n: Note, t: T) => ('k' in n ? t[n.k] : n.raw);

const btn = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const primary = 'rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50';
const field = 'mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white';
const card = 'rounded-xl border border-slate-200 bg-white p-5 space-y-4';
const when = (iso: string | null | undefined, lang: Lang) => (iso ? new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso)) : '');
const money = (n: number | undefined) => (typeof n === 'number' ? `$${n.toFixed(2)}` : '—');

/** A build that is still going: the page keeps asking for its status. */
export const isBuilding = (c: Pick<Character, 'state' | 'steps'> | null | undefined): boolean =>
  !!c && (['queued', 'running', 'building'].includes(c.state) || (!!c.steps?.some((s) => s.state === 'running') && !c.steps.some((s) => s.state === 'failed')));
export const allStepsOk = (c: Character | null): boolean => !!c?.steps?.length && c.steps.every((s) => s.state === 'ok');
const notConfigured = (e: unknown) => e instanceof ApiError && e.status === 503 && e.code === 'AVATAR_FACTORY_UNAVAILABLE';
const errText = (e: unknown, fb: string) => (e instanceof ApiError && e.status < 500 && e.message ? e.message : fb);

// Step pictures and the preview need the admin's token, so they are fetched and shown from memory (an <img src> cannot send it).
const blobCache = new Map<string, Promise<string>>();
function useAuthBlob(path: string | null, version: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return setUrl(null);
    const key = `${path}#${version}`;
    let p = blobCache.get(key);
    if (!p) {
      const token = getToken();
      p = fetch(apiUrl(path), { headers: token ? { Authorization: `Bearer ${token}` } : {} })
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
        .then((b) => URL.createObjectURL(b));
      p.catch(() => blobCache.delete(key));
      blobCache.set(key, p);
    }
    let live = true;
    p.then((u) => { if (live) setUrl(u); }).catch(() => { if (live) setUrl(null); });
    return () => { live = false; };
  }, [path, version]);
  return url;
}
const fileUrl = (id: string, name: string) => `${BASE}/${encodeURIComponent(id)}/files/${encodeURIComponent(name)}`;

const StateBadge: React.FC<{ state: string; t: T }> = ({ state, t }) => {
  const tone = state === 'ready' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : state === 'failed' ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-amber-50 text-amber-800 border-amber-200';
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${tone}`} data-testid="avatar-state" data-state={state}>{['queued', 'running', 'building'].includes(state) && <Loader2 size={12} className="animate-spin" />}{t.states[state] ?? state}</span>;
};

const StepIcon: React.FC<{ state: StepState }> = ({ state }) =>
  state === 'ok' ? <CheckCircle2 size={22} className="text-emerald-600 shrink-0" aria-hidden />
    : state === 'failed' ? <XCircle size={22} className="text-rose-600 shrink-0" aria-hidden />
      : state === 'running' ? <Loader2 size={22} className="text-amber-600 shrink-0 animate-spin" aria-hidden />
        : <Circle size={22} className="text-slate-300 shrink-0" aria-hidden />;

// A step picture at full size, over the page (Escape, the button or a click outside closes it); it can also open in a new tab.
const Lightbox: React.FC<{ src: string; alt: string; close: string; newTab: string; onClose: () => void }> = ({ src, alt, close, newTab, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/80 p-4" role="dialog" aria-modal="true" aria-label={alt} onClick={onClose} data-testid="avatar-lightbox">
      <div className="flex max-h-full max-w-full flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
        <img src={src} alt={alt} className="max-h-[80vh] max-w-[90vw] rounded-lg bg-white object-contain" data-testid="avatar-lightbox-image" />
        <div className="flex gap-2">
          <a href={src} target="_blank" rel="noopener noreferrer" className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100">{newTab}</a>
          <button type="button" className="rounded-lg bg-white px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100" onClick={onClose} autoFocus data-testid="avatar-lightbox-close">{close}</button>
        </div>
      </div>
    </div>
  );
};

const StepRow: React.FC<{ c: Character; s: Step; i: number; t: T; lang: Lang }> = ({ c, s, i, t, lang }) => {
  const label = lang === 'ar' ? s.label_ar : s.label_en;
  const message = lang === 'ar' ? s.message_ar : s.message_en;
  const img = useAuthBlob(s.image ? fileUrl(c.id, s.image) : null, `${s.ended_at ?? ''}${s.state}`);
  const [big, setBig] = useState(false);
  return (
    <li className={`flex gap-3 rounded-lg border p-3 ${s.state === 'failed' ? 'border-rose-200 bg-rose-50/50' : 'border-slate-200'}`} data-testid={`avatar-step-${s.key}`} data-state={s.state}>
      <StepIcon state={s.state} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2"><span className="text-xs text-slate-400">{i + 1}</span><b className="text-sm text-slate-900">{label}</b><span className="text-xs text-slate-500">{t.stepStates[s.state] ?? s.state}</span></div>
        {message && <p className={`text-sm ${s.state === 'failed' ? 'text-rose-700' : 'text-slate-600'}`} data-testid={`avatar-step-message-${s.key}`}>{message}</p>}
        {(s.started_at || s.ended_at) && <p className="text-xs text-slate-400">{when(s.started_at, lang)}{s.ended_at ? ` – ${when(s.ended_at, lang)}` : ''}</p>}
      </div>
      {s.image && (img
        ? <button type="button" className="shrink-0 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-500" onClick={() => setBig(true)} aria-label={t.enlarge(label)} data-testid={`avatar-step-open-${s.key}`}>
            <img src={img} alt={t.picture(label)} className="h-20 w-20 cursor-zoom-in rounded-md border border-slate-200 object-cover hover:opacity-90" data-testid={`avatar-step-image-${s.key}`} />
          </button>
        : <div className="h-20 w-20 rounded-md border border-dashed border-slate-200 bg-slate-50" aria-hidden />)}
      {big && img && <Lightbox src={img} alt={t.picture(label)} close={t.close} newTab={t.newTab} onClose={() => setBig(false)} />}
    </li>
  );
};

const Preview: React.FC<{ c: Character; t: T }> = ({ c, t }) => {
  const src = useAuthBlob(c.preview ? fileUrl(c.id, c.preview) : null, c.preview ?? '');
  if (!c.preview) return null;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-slate-900">{t.preview}</h4>
      {src ? <video src={src} controls playsInline className="block h-auto w-full max-w-[640px] rounded-lg border border-slate-200 bg-black" data-testid="avatar-preview" aria-label={t.preview} /> : <p className="text-sm text-slate-500">{t.loading}</p>}
    </div>
  );
};

const Detail: React.FC<{ c: Character; t: T; lang: Lang; busy: boolean; onPublish: (on: boolean) => void; onRetry: () => void; onBack: () => void }> = ({ c, t, lang, busy, onPublish, onRetry, onBack }) => {
  const ok = allStepsOk(c);
  const failed = !!c.steps?.some((s) => s.state === 'failed');
  const canToggle = !busy && (c.published || ok);
  return (
    <section className={card} data-testid="avatar-detail" data-id={c.id}>
      <button type="button" className="text-sm text-teal-700 hover:underline" onClick={onBack}>{t.back}</button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-slate-900" dir="auto">{c.name}</h3>
          <p className="text-sm text-slate-500">{t.langs[c.lang] ?? c.lang} · {t.cost} <span dir="ltr">{money(c.cost_usd)}</span>{c.created_at ? ` · ${t.created} ${when(c.created_at, lang)}` : ''}</p>
        </div>
        <StateBadge state={c.state} t={t} />
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 p-3">
        <label className={`flex items-center gap-3 text-sm font-medium ${canToggle ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}>
          <input type="checkbox" role="switch" className="h-5 w-5 accent-teal-600" checked={c.published} disabled={!canToggle} aria-checked={c.published} onChange={(e) => onPublish(e.target.checked)} data-testid="avatar-publish-toggle" />
          {t.published}
        </label>
        <span className="text-xs text-slate-500">{ok || c.published ? t.publishHelp : t.publishBlocked}</span>
        {failed && <button type="button" className={`${btn} ms-auto inline-flex items-center gap-2`} disabled={busy} onClick={onRetry} data-testid="avatar-retry"><RefreshCw size={16} aria-hidden />{busy ? t.retrying : t.retry}</button>}
      </div>
      {isBuilding(c) && <p className="text-xs text-slate-500" data-testid="avatar-live">{t.live}</p>}
      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-slate-900">{t.steps}</h4>
        <ol className="space-y-2">{(c.steps ?? []).map((s, i) => <StepRow key={s.key} c={c} s={s} i={i} t={t} lang={lang} />)}</ol>
      </div>
      <Preview c={c} t={t} />
    </section>
  );
};

const UploadForm: React.FC<{ t: T; lang: Lang; voices: Voice[]; onCreated: (id: string | undefined) => void; setNote: (s: Note | null) => void }> = ({ t, lang, voices, onCreated, setNote }) => {
  const [file, setFile] = useState<File | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [charLang, setCharLang] = useState<'ar' | 'en' | 'both'>('ar');
  const [voice, setVoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => voices.filter((v) => charLang === 'both' || !v.langs?.length || v.langs.includes(charLang)), [voices, charLang]);
  useEffect(() => { if (voice && !shown.some((v) => v.voice_id === voice)) setVoice(''); }, [shown, voice]);
  useEffect(() => () => { if (thumb) URL.revokeObjectURL(thumb); }, [thumb]);

  const pick = (f: File | null) => {
    setProblem(null);
    if (f && !['image/jpeg', 'image/png'].includes(f.type)) { setProblem(t.badType); setFile(null); setThumb(null); return; }
    if (f && f.size > MAX_BYTES) { setProblem(t.tooBig); setFile(null); setThumb(null); return; }
    setFile(f);
    setThumb(f ? URL.createObjectURL(f) : null);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNote(null);
    if (!file || !name.trim() || !voice) { setProblem(t.needAll); return; }
    const form = new FormData();
    form.append('photo', file);
    form.append('name', name.trim());
    form.append('lang', charLang);
    form.append('voice_id', voice);
    setBusy(true);
    try {
      const out = await apiRequest<{ id?: string }>('POST', BASE, form);
      setNote({ k: 'started' });
      setFile(null); setThumb(null); setName(''); setVoice('');
      if (inputRef.current) inputRef.current.value = '';
      onCreated(out?.id);
    } catch (err) {
      setProblem(errText(err, t.failed));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className={card} onSubmit={submit} data-testid="avatar-upload-form">
      <h3 className="text-base font-semibold text-slate-900">{t.newChar}</h3>
      <div className="grid gap-4 md:grid-cols-[auto,1fr]">
        <label className="flex h-32 w-32 cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 text-center text-xs text-slate-500 hover:border-teal-500">
          {thumb ? <img src={thumb} alt="" className="h-full w-full object-cover" /> : <><Upload size={22} aria-hidden /><span className="px-2">{t.photo}</span></>}
          <input ref={inputRef} type="file" accept="image/jpeg,image/png" className="sr-only" aria-label={t.photo} onChange={(e) => pick(e.target.files?.[0] ?? null)} data-testid="avatar-photo" />
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm text-slate-700">{t.name}<input className={field} dir="auto" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required data-testid="avatar-name" /></label>
          <label className="text-sm text-slate-700">{t.lang}
            <select className={field} value={charLang} onChange={(e) => setCharLang(e.target.value as 'ar' | 'en' | 'both')} data-testid="avatar-lang">
              {(['ar', 'en', 'both'] as const).map((l) => <option key={l} value={l}>{t.langs[l]}</option>)}
            </select>
          </label>
          <label className="text-sm text-slate-700">{t.voice}
            <select className={field} value={voice} onChange={(e) => setVoice(e.target.value)} required data-testid="avatar-voice">
              <option value="">{t.chooseVoice}</option>
              {shown.map((v) => <option key={v.voice_id} value={v.voice_id}>{lang === 'ar' ? v.label_ar : v.label_en}</option>)}
            </select>
          </label>
        </div>
      </div>
      {problem && <p className="text-sm text-rose-700" role="alert" data-testid="avatar-form-problem">{problem}</p>}
      <button type="submit" className={`${primary} inline-flex items-center gap-2`} disabled={busy} data-testid="avatar-submit">{busy && <Loader2 size={16} className="animate-spin" aria-hidden />}{busy ? t.creating : t.create}</button>
    </form>
  );
};

export const AvatarCharacters: React.FC = () => {
  const [lang, setLang] = useState<Lang>(initialLang);
  const t = TEXT[lang];
  const spark = useUiDesign() === 'spark';
  const [list, setList] = useState<Character[] | null>(null);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [off, setOff] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Character | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const [l, v] = await Promise.all([apiRequest<{ characters: Character[] }>('GET', BASE), voices.length ? Promise.resolve({ voices }) : apiRequest<{ voices: Voice[] }>('GET', `${BASE}/voices`)]);
      setList(l.characters ?? []);
      setVoices(v.voices ?? []);
      setOff(false);
      setErr(null);
    } catch (e) {
      if (notConfigured(e)) setOff(true);
      else setErr(errText(e, TEXT.en.failed));
    }
  }, [voices]);
  const loadDetail = useCallback(async (id: string) => {
    try {
      setDetail(await apiRequest<Character>('GET', `${BASE}/${encodeURIComponent(id)}`));
    } catch (e) {
      if (notConfigured(e)) setOff(true);
      else setErr(errText(e, TEXT.en.failed));
    }
  }, []);

  useEffect(() => { void loadList(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setDetail(null); if (selected) void loadDetail(selected); }, [selected, loadDetail]);

  // Poll while something builds: the open character, or any character in the list.
  const building = (selected ? isBuilding(detail) : false) || !!list?.some((c) => isBuilding(c));
  useEffect(() => {
    if (!building || off) return;
    const id = window.setInterval(() => { void loadList(); if (selected) void loadDetail(selected); }, POLL_MS);
    return () => window.clearInterval(id);
  }, [building, off, selected, loadList, loadDetail]);

  const act = async (path: string, ok: Note) => {
    if (!selected) return;
    setBusy(true);
    setNote(null);
    try {
      await apiRequest('POST', `${BASE}/${encodeURIComponent(selected)}/${path}`);
      setNote(ok);
    } catch (e) {
      setNote({ raw: errText(e, t.failed) });
    } finally {
      setBusy(false);
      await Promise.all([loadDetail(selected), loadList()]);
    }
  };

  return (
    <div className={spark ? 'sp-page p-4 sm:p-8 sp-stack' : 'space-y-5 p-4 sm:p-8'} dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang} data-testid="avatar-characters">
      {spark ? (
        <>
          <SparkPageHeader eyebrow={lang === 'ar' ? 'المعلم الذكي' : 'AI tutor'} title={t.title} help={t.intro} actions={<LangSwitch lang={lang} setLang={setLang} />} />
          {note && <p className="sp-quote" role="status" data-testid="avatar-note">{noteText(note, t)}</p>}
          {err && !off && <p className="text-sm text-rose-700" role="alert">{err === TEXT.en.failed ? t.failed : err}</p>}
        </>
      ) : (
      <section className={card}>
        <div className="flex items-start justify-between gap-3"><h2 className="text-lg font-semibold text-slate-900">{t.title}</h2><LangSwitch lang={lang} setLang={setLang} /></div>
        <p className="text-sm text-slate-600">{t.intro}</p>
        {note && <p className="rounded-lg bg-teal-50 px-3 py-2 text-sm text-teal-800" role="status" data-testid="avatar-note">{noteText(note, t)}</p>}
        {err && !off && <p className="text-sm text-rose-700" role="alert">{err === TEXT.en.failed ? t.failed : err}</p>}
      </section>
      )}

      {off ? (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-5 space-y-1" data-testid="avatar-not-configured">
          <p className="font-semibold text-amber-900">{t.notConfigured}</p>
          <p className="text-sm text-amber-800">{t.notConfiguredHelp}</p>
        </section>
      ) : list === null ? (
        !err && <p className="text-sm text-slate-500">{t.loading}</p>
      ) : selected ? (
        detail ? <Detail c={detail} t={t} lang={lang} busy={busy} onBack={() => { setSelected(null); setNote(null); }} onRetry={() => void act('retry', { k: 'retried' })} onPublish={(on) => { setDetail((d) => (d ? { ...d, published: on } : d)); void act(on ? 'publish' : 'unpublish', { k: on ? 'nowPublished' : 'nowUnpublished' }); }} /> : <p className="text-sm text-slate-500">{t.loading}</p>
      ) : (
        <>
          <UploadForm t={t} lang={lang} voices={voices} setNote={setNote} onCreated={(id) => { void loadList(); if (id) setSelected(id); }} />
          <section className={card} data-testid="avatar-list">
            <h3 className="text-base font-semibold text-slate-900">{t.list}</h3>
            {list.length === 0 ? <p className="text-sm text-slate-500">{t.none}</p> : (
              <ul className="divide-y divide-slate-100">
                {list.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-3 py-3" data-testid="avatar-char-row" data-id={c.id}>
                    <div className="min-w-0 flex-1">
                      <b className="text-sm text-slate-900" dir="auto">{c.name}</b>
                      <p className="text-xs text-slate-500">{t.langs[c.lang] ?? c.lang} · {t.cost} <span dir="ltr">{money(c.cost_usd)}</span>{c.created_at ? ` · ${when(c.created_at, lang)}` : ''}</p>
                    </div>
                    <StateBadge state={c.state} t={t} />
                    {c.published && <span className="rounded-full bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-700" data-testid="avatar-published-badge">{t.published}</span>}
                    <button type="button" className={btn} onClick={() => { setNote(null); setSelected(c.id); }} data-testid="avatar-open">{t.open}</button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
};

export default AvatarCharacters;

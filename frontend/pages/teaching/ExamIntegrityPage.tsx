import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Loader2, ShieldCheck } from 'lucide-react';
import { fetchIntegrityAttempt, fetchIntegrityFlags, reopenAutoClosedAttempt, reviewIntegrityFlag, type IntegrityFlagList, type IntegrityFlagRow } from '../../services/apiService';
import { duration, integrityText, localeOf, pct, type IntegrityLang, type IntegrityText } from '../../services/examIntegrityText';
import { toast } from '../../services/toastService';

/** A sentence with a name or title in it (a person, an objective): it is isolated (<bdi>), so an Arabic name in English, or the reverse, never pulls
 *  the date beside it out of order ("Normal, by ريم الحربي, 14 Dec 2026"). The text itself is unchanged. */
function isolateName(text: string, name: string | null): React.ReactNode {
  if (!name || !text.includes(name)) return text;
  const at = text.indexOf(name);
  return <>{text.slice(0, at)}<bdi>{name}</bdi>{text.slice(at + name.length)}</>;
}

// Exam integrity, step 3 (docs/lms/ANTI_CHEAT.md "The exam integrity page"): the flags the rules raised, for the teacher (their
// classes) and the director (the whole school); the server decides who sees what. A flag is evidence, never a verdict: the
// teacher marks it "Normal" or "Needs follow-up". Fusha Arabic (right to left) or English, chosen on the page; works at phone width.

const LANG_KEY = 'enara_integrity_lang';
function initialLang(): IntegrityLang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'ar' || saved === 'en') return saved;
  } catch { /* private window */ }
  return typeof navigator !== 'undefined' && /^ar\b/i.test(navigator.language || '') ? 'ar' : 'en';
}

// In Arabic the page sets an Arabic font (loaded in index.html, as the Saudi, parents' and login pages do). The app's stack has none,
// so Arabic used to fall back to whatever the device has, and a space next to a name in <bdi> could come from the Latin font and
// all but vanish ("وإجابةراكان"). One Arabic font for the letters and the spaces keeps every gap a full space.
const ARABIC_FONT: React.CSSProperties = { fontFamily: "'IBM Plex Sans Arabic', 'Source Sans 3', system-ui, sans-serif" };
const pageFont = (t: IntegrityText) => (t.lang === 'ar' ? ARABIC_FONT : undefined);

const STRENGTH_TONE: Record<string, string> = { high: 'bg-rose-100 text-rose-800 border-rose-200', medium: 'bg-amber-100 text-amber-900 border-amber-200', low: 'bg-slate-100 text-slate-700 border-slate-200' };
const STATUS_TONE: Record<string, string> = { new: 'bg-sky-100 text-sky-800', normal: 'bg-emerald-100 text-emerald-800', needs_followup: 'bg-orange-100 text-orange-900' };

const when = (iso: string | null | undefined, t: IntegrityText, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }) => {
  if (!iso) return '—';
  try { return new Intl.DateTimeFormat(localeOf(t.lang), opts).format(new Date(iso)); } catch { return new Date(iso).toLocaleString(); }
};
const typeName = (type: string, t: IntegrityText) => t.type[type] ?? type;

type Filters = { classId: string; assessmentId: string; strength: string; type: string; status: string };
const NO_FILTERS: Filters = { classId: '', assessmentId: '', strength: '', type: '', status: '' };

export const ExamIntegrityPage: React.FC = () => {
  const [lang, setLang] = useState<IntegrityLang>(initialLang);
  const t = integrityText(lang);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [data, setData] = useState<IntegrityFlagList | null>(null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<IntegrityFlagRow | null>(null);

  const switchLang = () => {
    const next: IntegrityLang = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    try { localStorage.setItem(LANG_KEY, next); } catch { /* private window */ }
  };
  const load = useCallback(() => {
    setFailed(false);
    fetchIntegrityFlags(filters).then(setData).catch(() => { setFailed(true); setData(null); });
  }, [filters]);
  useEffect(() => { load(); }, [load]);

  const langButton = (
    <button type="button" onClick={switchLang} data-testid="integrity-lang" lang={lang === 'ar' ? 'en' : 'ar'}
      className="min-h-[40px] px-3 rounded-full border border-slate-300 bg-white text-sm font-semibold text-slate-700 shrink-0">{t.switchTo}</button>
  );

  if (opened) {
    return (
      <div className="max-w-4xl mx-auto p-4 sm:p-8 space-y-4" dir={t.dir} lang={t.lang} style={pageFont(t)} data-testid="integrity-page">
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={() => { setOpened(null); load(); }} className="inline-flex items-center gap-1 min-h-[40px] text-sm font-semibold text-teal-700">
            <ArrowLeft className="w-4 h-4 rtl:-scale-x-100" aria-hidden="true" /> {t.back}
          </button>
          {langButton}
        </div>
        <FlagDetail key={opened.id} flag={opened} t={t} onOpen={setOpened} />
      </div>
    );
  }

  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLSelectElement>) => setFilters({ ...filters, [k]: e.target.value });
  const select = 'w-full min-h-[40px] border border-slate-300 rounded-lg px-2 bg-white text-sm text-slate-800';
  const filtered = Object.values(filters).some(Boolean);
  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-8 space-y-4" dir={t.dir} lang={t.lang} style={pageFont(t)} data-testid="integrity-page">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2"><ShieldCheck className="w-6 h-6 text-teal-700 shrink-0" aria-hidden="true" /> {t.title}</h1>
          <p className="text-sm text-slate-600 mt-1">{t.intro}</p>
          {data && <p className="text-xs font-semibold text-slate-500 mt-1" data-testid="integrity-scope">{t.scope[data.scope]}</p>}
        </div>
        {langButton}
      </div>

      <div role="group" aria-label={t.statusFilter} className="flex flex-wrap gap-2">
        {(['', 'new', 'needs_followup', 'normal'] as const).map((s) => {
          const on = filters.status === s;
          const n = data ? (s ? data.counts[s] : data.counts.all) : null;
          return (
            <button key={s || 'all'} type="button" aria-pressed={on} data-testid={`integrity-status-${s || 'all'}`} onClick={() => setFilters({ ...filters, status: s })}
              className={`min-h-[36px] px-3 rounded-full border text-sm font-semibold ${on ? 'bg-teal-700 border-teal-700 text-white' : 'bg-white border-slate-300 text-slate-700'}`}>
              {t.status[s || 'all']}{n !== null && <span className={`ms-1.5 tabular-nums ${on ? 'text-teal-100' : 'text-slate-500'}`}>{n}</span>}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="text-xs font-semibold text-slate-600 space-y-1">
          <span>{t.classLabel}</span>
          <select className={select} value={filters.classId} onChange={set('classId')} data-testid="integrity-filter-class">
            <option value="">{t.allClasses}</option>
            {data?.filters.classes.map((c) => <option key={c.id} value={c.id}>{c.id === 'self' ? t.selfPaced : c.name ?? c.id}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600 space-y-1">
          <span>{t.testLabel}</span>
          <select className={select} value={filters.assessmentId} onChange={set('assessmentId')} data-testid="integrity-filter-test">
            <option value="">{t.allTests}</option>
            {data?.filters.assessments.map((a) => <option key={a.id} value={a.id}>{a.title ?? a.id}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600 space-y-1">
          <span>{t.strengthLabel}</span>
          <select className={select} value={filters.strength} onChange={set('strength')} data-testid="integrity-filter-strength">
            <option value="">{t.allStrengths}</option>
            {(['high', 'medium', 'low'] as const).map((s) => <option key={s} value={s}>{t.strength[s]}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600 space-y-1">
          <span>{t.typeLabel}</span>
          <select className={select} value={filters.type} onChange={set('type')} data-testid="integrity-filter-type">
            <option value="">{t.allTypes}</option>
            {data?.filters.types.map((k) => <option key={k} value={k}>{typeName(k, t)}</option>)}
          </select>
        </label>
      </div>

      {failed ? (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 text-sm text-rose-800 flex flex-wrap items-center gap-3">
          {t.loadFailed}
          <button type="button" onClick={load} className="min-h-[36px] px-3 rounded-lg border border-rose-300 bg-white font-semibold">{t.retry}</button>
        </div>
      ) : !data ? (
        <p className="text-sm text-slate-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> {t.loading}</p>
      ) : !data.flags.length ? (
        <p className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-600" data-testid="integrity-empty">{filtered && data.counts.all ? t.emptyFiltered : t.empty}</p>
      ) : (
        <>
          <ul className="space-y-3" data-testid="integrity-list">
            {data.flags.map((f) => (
              <li key={f.id}>
                <button type="button" onClick={() => setOpened(f)} data-testid="integrity-flag" data-flag-id={f.id} data-type={f.type}
                  className="w-full text-start bg-white border border-slate-200 rounded-xl p-4 hover:border-teal-400 focus:outline-none focus:ring-2 focus:ring-teal-600 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-xs font-bold px-2 py-0.5 rounded border ${STRENGTH_TONE[f.strength]}`}>{t.strength[f.strength]}</span>
                    <span className="text-sm font-semibold text-slate-900">{typeName(f.type, t)}</span>
                    {f.lock?.reopened && <span className="ms-auto text-xs font-semibold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800" data-testid="integrity-flag-reopened">{t.reopened}</span>}
                    <span className={`${f.lock?.reopened ? '' : 'ms-auto '}text-xs font-semibold px-2 py-0.5 rounded ${STATUS_TONE[f.status]}`} data-testid="integrity-flag-status">{t.status[f.status]}</span>
                  </div>
                  <p className="text-sm text-slate-800">{f.reason[t.lang]}</p>
                  <p className="text-xs text-slate-500">
                    <bdi>{f.studentName ?? f.studentId}</bdi> · <bdi>{f.classId ? f.className ?? f.classId : t.selfPaced}</bdi> · <bdi>{f.assessmentTitle ?? f.assessmentId}</bdi> · {when(f.createdAt, t)}
                  </p>
                </button>
              </li>
            ))}
          </ul>
          {data.more && <p className="text-xs text-slate-500">{t.more(data.flags.length, data.total)}</p>}
        </>
      )}
    </div>
  );
};

/** One flag: who, which test, why, the evidence (the test's recorded events and the rule's facts), the other flags on the same
 * test, and the two buttons. */
function FlagDetail({ flag, t, onOpen }: { flag: IntegrityFlagRow; t: IntegrityText; onOpen: (f: IntegrityFlagRow) => void }) {
  const [view, setView] = useState<any | null>(null);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState(flag.status);
  const [review, setReview] = useState<{ by: string | null; at: string | null; note: string | null }>({ by: flag.reviewedByName, at: flag.reviewedAt, note: null });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    fetchIntegrityAttempt(flag.attemptId).then((v) => {
      setView(v);
      const mine = (v.flags ?? []).find((x: any) => x.id === flag.id);
      if (mine) { setStatus(mine.status); setReview({ by: mine.reviewedByName ?? null, at: mine.reviewedAt ?? null, note: mine.reviewNote ?? null }); }
    }).catch(() => setFailed(true));
  }, [flag.attemptId, flag.id]);
  useEffect(() => { load(); }, [load]);

  const decide = async (next: 'normal' | 'needs_followup') => {
    setBusy(true);
    try {
      const r = await reviewIntegrityFlag(flag.id, next, note.trim() || undefined);
      setStatus(r.flag.status as IntegrityFlagRow['status']);
      setReview({ by: r.flag.reviewedByName, at: r.flag.reviewedAt, note: r.flag.reviewNote });
      setNote('');
      toast.success(t.saved, `${typeName(flag.type, t)}: ${t.status[next]}`);
    } catch {
      toast.error(t.notSaved, t.retry);
    } finally {
      setBusy(false);
    }
  };

  // Locked exam (track C): an attempt the platform closed on its own can be reopened from here (its endpoint updates the flag).
  const reopen = async (assignmentId: string) => {
    setBusy(true);
    try {
      await reopenAutoClosedAttempt(assignmentId, flag.attemptId);
      toast.success(t.saved, t.reopened);
    } catch (err) {
      if ((err as { status?: number })?.status !== 409) toast.error(t.notSaved, t.retry);
    } finally {
      setBusy(false);
      load();
    }
  };

  const ids: string[] = view?.questionIds ?? [];
  const qName = (id: string | null | undefined) => {
    if (!id || id === '_none') return null;
    const i = ids.indexOf(id);
    return t.questionN(i >= 0 ? i + 1 : id);
  };
  const full = (view?.flags ?? []).find((x: any) => x.id === flag.id);
  const others = (view?.flags ?? []).filter((x: any) => x.id !== flag.id);
  const context: any[] = view?.context ?? [];
  const s = view?.summary;
  const card = 'bg-white border border-slate-200 rounded-xl p-4 sm:p-5';

  return (
    <div className="space-y-4" data-testid="integrity-detail" data-flag-id={flag.id}>
      <section className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`text-xs font-bold px-2 py-0.5 rounded border ${STRENGTH_TONE[flag.strength]}`}>{t.strength[flag.strength]}</span>
          <h1 className="text-lg font-bold text-slate-900">{typeName(flag.type, t)}</h1>
          <span className={`ms-auto text-xs font-semibold px-2 py-0.5 rounded ${STATUS_TONE[status]}`} data-testid="integrity-detail-status">{t.status[status]}</span>
        </div>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
          <Row label={t.student} value={<bdi>{flag.studentName ?? flag.studentId}</bdi>} />
          <Row label={t.classCol} value={<bdi>{flag.classId ? flag.className ?? flag.classId : t.selfPaced}</bdi>} />
          <Row label={t.test} value={<bdi>{flag.assessmentTitle ?? flag.assessmentId}</bdi>} />
          <Row label={t.submitted} value={when(view?.attempt?.submittedAt, t)} />
          <Row label={t.flagged} value={when(flag.createdAt, t)} />
        </dl>
        <div>
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-500">{t.why}</h2>
          <p className="text-sm text-slate-900 mt-1" data-testid="integrity-reason">{flag.reason[t.lang]}</p>
        </div>
      </section>

      <section className={`${card} space-y-3`} aria-labelledby="integrity-decision">
        <h2 id="integrity-decision" className="text-sm font-bold text-slate-900">{t.decision}</h2>
        <p className="text-sm text-slate-600" data-testid="integrity-reviewed">
          {status === 'new' ? t.notReviewed : isolateName(t.reviewedBy(t.status[status], review.by, when(review.at, t)), review.by)}
          {review.note && <span className="block mt-1 text-slate-700" dir="auto">{review.note}</span>}
        </p>
        {full?.source === 'platform_lock' && (
          <div className="space-y-2" data-testid="integrity-lock">
            {full.evidence?.reopened ? (
              <p className="text-sm text-slate-700" data-testid="integrity-reopened">
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 me-2">{t.reopened}</span>
                {isolateName(t.reopenedBy(full.evidence.reopened.byName ?? null, when(full.evidence.reopened.at, t)), full.evidence.reopened.byName ?? null)}
              </p>
            ) : full.evidence?.reopenable === true && full.evidence?.assignmentId ? (
              <button type="button" disabled={busy} onClick={() => reopen(String(full.evidence.assignmentId))} data-testid="integrity-reopen"
                className="min-h-[44px] px-4 rounded-lg text-sm font-semibold bg-teal-700 text-white disabled:opacity-50">{t.reopen}</button>
            ) : null}
          </div>
        )}
        <textarea aria-label={t.note} placeholder={t.note} dir="auto" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
          className="w-full border border-slate-300 rounded-lg p-2.5 text-sm min-h-[64px]" />
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} aria-pressed={status === 'normal'} onClick={() => decide('normal')} data-testid="integrity-normal"
            className={`min-h-[44px] px-4 rounded-lg text-sm font-semibold border disabled:opacity-50 ${status === 'normal' ? 'bg-emerald-700 border-emerald-700 text-white' : 'bg-white border-emerald-600 text-emerald-800'}`}>{t.normal}</button>
          <button type="button" disabled={busy} aria-pressed={status === 'needs_followup'} onClick={() => decide('needs_followup')} data-testid="integrity-followup"
            className={`min-h-[44px] px-4 rounded-lg text-sm font-semibold border disabled:opacity-50 ${status === 'needs_followup' ? 'bg-orange-700 border-orange-700 text-white' : 'bg-white border-orange-600 text-orange-800'}`}>{t.followUp}</button>
        </div>
      </section>

      <section className={`${card} space-y-3`} data-testid="integrity-evidence">
        <h2 className="text-sm font-bold text-slate-900">{t.evidence}</h2>
        {failed ? (
          <p className="text-sm text-rose-800">{t.loadFailed} <button type="button" onClick={load} className="font-semibold underline">{t.retry}</button></p>
        ) : !view ? (
          <p className="text-sm text-slate-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> {t.loading}</p>
        ) : (
          <>
            {full && <RuleFacts flag={full} t={t} qName={qName} />}
            {s && s.events > 0 ? (
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm" data-testid="integrity-facts">
                <Row label={t.facts.leaves} value={s.leaves} />
                {s.leaves > 0 && <Row label={t.facts.awayMs} value={duration(s.awayMs, t.lang)} />}
                {s.leaves > 0 && <Row label={t.facts.longestAwayMs} value={duration(s.longestAwayMs, t.lang)} />}
                <Row label={t.facts.pastes} value={s.pastes} />
                {s.pastes > 0 && <Row label={t.facts.pasteChars} value={s.pasteChars} />}
                <Row label={t.facts.devices} value={s.devices} />
                <Row label={t.facts.pages} value={s.pages} />
                <Row label={t.facts.events} value={s.events} />
              </dl>
            ) : (
              <p className="text-sm text-slate-500">{t.noEvents}</p>
            )}
            {s?.periods?.length > 0 && (
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{t.periodsTitle}</h3>
                <ol className="mt-1 space-y-1 text-sm text-slate-700" data-testid="integrity-periods">
                  {s.periods.slice(0, 30).map((p: any, i: number) => (
                    <li key={i} className="tabular-nums">
                      <bdi>{when(p.from, t, { timeStyle: 'medium' })}</bdi> – <bdi>{when(p.to, t, { timeStyle: 'medium' })}</bdi> · {duration(p.ms, t.lang)} · {t.away[p.kind] ?? p.kind}
                      {qName(p.questionId) && <> · {qName(p.questionId)}</>}{p.open && <> · {t.stillAway}</>}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
      </section>

      {context.length > 0 && (
        <section className={`${card} space-y-2`} data-testid="integrity-context">
          <h2 className="text-sm font-bold text-slate-900">{t.contextTitle}</h2>
          <p className="text-xs text-slate-500">{t.contextNote}</p>
          <ul className="space-y-2">
            {context.map((c) => (
              <li key={c.id} className="border border-slate-200 rounded-lg p-3 space-y-2" data-testid="integrity-context-item" data-type={c.type}>
                <p className="text-sm font-semibold text-slate-900">{typeName(c.type, t)}</p>
                <p className="text-sm text-slate-700">{c.reason?.[t.lang]}</p>
                <RuleFacts flag={c} t={t} qName={qName} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {others.length > 0 && (
        <section className={`${card} space-y-2`}>
          <h2 className="text-sm font-bold text-slate-900">{t.otherFlags}</h2>
          <ul className="space-y-2">
            {others.map((o: any) => (
              <li key={o.id}>
                <button type="button" onClick={() => onOpen({ ...flag, ...o, studentName: flag.studentName, className: flag.className })} data-testid="integrity-other-flag" data-type={o.type}
                  className="w-full text-start border border-slate-200 rounded-lg p-3 hover:border-teal-400 space-y-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={`text-xs font-bold px-2 py-0.5 rounded border ${STRENGTH_TONE[o.strength]}`}>{t.strength[o.strength]}</span>
                    <span className="text-sm font-semibold text-slate-900">{typeName(o.type, t)}</span>
                    <span className={`ms-auto text-xs font-semibold px-2 py-0.5 rounded ${STATUS_TONE[o.status]}`}>{t.status[o.status]}</span>
                  </span>
                  <span className="block text-sm text-slate-700">{o.reason?.[t.lang]}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b border-slate-100 py-1">
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-semibold text-slate-900 text-end tabular-nums">{value}</dd>
    </div>
  );
}

/** What the rule itself looked at, per kind (rules.ts evidence): the questions and levels, the times, the earlier scores, the pastes. */
function RuleFacts({ flag, t, qName }: { flag: any; t: IntegrityText; qName: (id: string | null | undefined) => string | null }) {
  const e = flag.evidence ?? {};
  const hits: any[] = Array.isArray(e.hits) ? e.hits : [];
  const box = 'border border-slate-200 rounded-lg p-3 text-sm space-y-1';
  if (flag.type === 'unexpected_correct' && typeof e.items === 'number') {
    const qs: any[] = Array.isArray(e.questions) ? e.questions : [];
    const c = e.confirm ?? null;
    const conf = (flag.confirmation ?? {}) as { state?: string; right?: number; items?: unknown[]; why?: string };
    const state = conf.state ?? 'not_sent';
    const result = state === 'not_both_wrong' && typeof conf.right === 'number' ? t.uc.confirmRight(conf.right, conf.items?.length ?? 2)
      : state === 'skipped' && conf.why ? t.uc.confirmSkipped[conf.why] ?? t.uc.confirmState.skipped
      : t.uc.confirmState[state] ?? state;
    const one = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
    const objectives = new Set(qs.map((q) => q.objectiveId).filter(Boolean));
    return (
      <div className="space-y-3" data-testid="integrity-rule-facts">
        {/* In plain words first; the model's numbers are under "Technical details". */}
        <p className="text-sm font-semibold text-slate-900" data-testid="integrity-uc-summary">
          {t.uc.summary(e.right, e.items, e.expected, objectives.size <= 1, e.level === 'review')}
        </p>
        {e.level === 'review' && state === 'both_wrong' && <p className="text-sm text-slate-700" data-testid="integrity-shown-because">{t.uc.shownBecause}</p>}
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
          <Row label={t.uc.items} value={e.items} />
          <Row label={t.uc.right} value={e.right} />
          <Row label={t.uc.expected} value={one(e.expected)} />
        </dl>
        {c && (
          <p className="text-sm" data-testid="integrity-confirmation">
            {/* Before: what will be asked. Sent or answered: what was asked, and the result. Not asked: why. */}
            {state === 'skipped' ? (
              <span className="text-slate-500">{isolateName(t.uc.confirmOn(c.objectiveTitle ?? null), c.objectiveTitle ?? null)}: </span>
            ) : (
              <>
                <span className="text-slate-500">{t.uc.confirm}: </span>
                {isolateName((state === 'not_sent' || state === 'starting' ? t.uc.confirmPlan : t.uc.confirmAsked)(c.questions ?? 2, c.objectiveTitle ?? null), c.objectiveTitle ?? null)}
                {' · '}
              </>
            )}
            <span className="font-semibold" data-testid="integrity-confirmation-result" data-state={state}>{result}</span>
          </p>
        )}
        <details className="group border border-slate-200 rounded-lg" data-testid="integrity-tech">
          <summary className="cursor-pointer select-none px-3 py-2 min-h-[44px] flex items-center text-sm font-semibold text-slate-700">{t.uc.technical}</summary>
          <div className="px-3 pb-3 space-y-3">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
              <Row label={t.uc.zPlain} value={<span>{one(e.z)} <span className="text-xs font-normal text-slate-500">({t.uc.threshold(e.level === 'review' ? e.thresholds?.review : e.thresholds?.flag, e.level)})</span></span>} />
            </dl>
            {qs.length > 0 && (
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{t.uc.questionsTitle}</h3>
                <ul className="mt-1 divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {qs.map((q, i) => (
                    <li key={i} className="px-3 py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="integrity-uc-question">
                      <span className="font-semibold text-slate-900 min-w-[5.5rem]">{qName(q.questionId) ?? q.questionId}</span>
                      <span className={`text-xs px-2 py-0.5 rounded ${q.right ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>{q.right ? t.uc.rightMark : t.uc.wrongMark}</span>
                      <span><span className="text-slate-500">{t.uc.chance}: </span>{pct(q.p * 100, t.lang)}</span>
                      <span><span className="text-slate-500">{t.uc.level}: </span>{q.levelSource === 'default' ? t.uc.unknownLevel(q.level) : t.ktLevel(q.level)}</span>
                      <span className="text-slate-600">{q.classmates ? t.uc.classmates(q.classmatesRightRate, q.classmates) : t.uc.noClassmates(q.classmatesRightRate)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      </div>
    );
  }
  if (flag.type === 'semantic_similarity' && Array.isArray(e.pairs) && e.pairs.length) {
    // Track B step 6 (backend examIntegrity/mishkat/runSimilarity.ts): the closest pair first, in plain words; the numbers below.
    const [top, ...rest] = e.pairs as any[];
    const partner: string | null = top.partnerName ?? null;
    const q = qName(top.questionId) ?? t.questionN(top.questionNumber);
    const near = top.lang === 'ar';
    const two = (x: number) => (typeof x === 'number' ? x.toFixed(2) : '—');
    const band = (Array.isArray(e.thresholds) ? e.thresholds : []).find((b: any) => {
      const w = Math.min(...(top.words ?? [0]));
      return w >= b.minWords && (b.maxWords == null || w <= b.maxWords);
    });
    const th = band ? band[top.strength] : undefined;
    return (
      <div className="space-y-3" data-testid="integrity-rule-facts">
        <p className="text-sm font-semibold text-slate-900" data-testid="integrity-sim-summary">
          {isolateName(t.sim.summary(top.questionNumber, partner, near), partner)}
        </p>
        <p className="text-sm text-slate-700">{t.sim.caution}</p>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
          <Row label={t.sim.question} value={q} />
          <Row label={t.sim.classmate} value={<bdi>{partner ?? top.partnerStudentId}</bdi>} />
          {Array.isArray(top.words) && <Row label={t.sim.lengths} value={t.sim.wordsPair(top.words[0], top.words[1])} />}
          <Row label={t.sim.compared} value={top.classAnswers} />
          <Row label={t.sim.language} value={t.sim.langName[top.lang] ?? top.lang} />
        </dl>
        {rest.length > 0 && (
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{t.sim.alsoClose}</h3>
            <ul className="mt-1 space-y-1 text-sm text-slate-700">
              {rest.map((p, i) => <li key={i}>{isolateName(t.sim.alsoItem(qName(p.questionId) ?? t.questionN(p.questionNumber), p.partnerName ?? null), p.partnerName ?? null)}</li>)}
            </ul>
          </div>
        )}
        <details className="group border border-slate-200 rounded-lg" data-testid="integrity-tech">
          <summary className="cursor-pointer select-none px-3 py-2 min-h-[44px] flex items-center text-sm font-semibold text-slate-700">{t.uc.technical}</summary>
          <div className="px-3 pb-3">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
              <Row label={t.sim.score} value={<span>{two(top.score)}{th !== undefined && <span className="text-xs font-normal text-slate-500"> ({t.sim.threshold(th)})</span>}</span>} />
              <Row label={t.sim.cos} value={two(top.cos)} />
              <Row label={t.sim.excess} value={two(top.excess)} />
              <Row label={t.sim.margin} value={two(top.margin)} />
              <Row label={t.sim.rare} value={two(top.rareExcess)} />
              <Row label={t.sim.phrases} value={two(top.sharedPhrases)} />
              {e.encoder && <Row label={t.sim.model} value={<bdi dir="ltr" className="text-xs break-all">{String(e.encoder)}</bdi>} />}
            </dl>
          </div>
        </details>
      </div>
    );
  }
  if (flag.type === 'weak_but_correct' && hits.length) {
    return (
      <ul className="space-y-2" data-testid="integrity-rule-facts">
        {hits.map((h, i) => {
          const lb = h.levelBefore ?? {};
          const level = lb.source === 'kt' && typeof lb.p === 'number' ? t.ktLevel(lb.p) : t.masteryStatus[lb.status] ?? lb.status ?? '—';
          const hard = (h.hard ?? []).map((k: string) => (k === 'difficulty' && h.difficulty != null ? t.hard.difficulty(h.difficulty)
            : k === 'bloom' && h.cognitiveLevel != null ? t.hard.bloom(h.cognitiveLevel)
            : k === 'classmates' && h.classmatesCorrectRate != null ? t.hard.classmates(h.classmatesCorrectRate) : null)).filter(Boolean).join(t.lang === 'ar' ? '، ' : ', ');
          return (
            <li key={i} className={box}>
              <p className="font-semibold text-slate-900">{qName(h.questionId) ?? h.questionId}</p>
              <p><span className="text-slate-500">{t.objective}: </span><bdi>{h.objectiveTitle ?? h.objectiveId}</bdi></p>
              <p><span className="text-slate-500">{t.levelBefore}: </span>{level}</p>
              {hard && <p><span className="text-slate-500">{t.hardBecause}: </span>{hard}</p>}
            </li>
          );
        })}
      </ul>
    );
  }
  if (flag.type === 'speed' && hits.length) {
    return (
      <ul className="space-y-2" data-testid="integrity-rule-facts">
        {hits.map((h, i) => (
          <li key={i} className={box}>
            <p className="font-semibold text-slate-900">{qName(h.questionId) ?? h.questionId}</p>
            <p><span className="text-slate-500">{t.answeredIn}: </span>{duration(h.ms, t.lang)}</p>
            <p><span className="text-slate-500">{t.classMedian}: </span>{duration(h.classMedianMs, t.lang)}</p>
            <p><span className="text-slate-500">{t.ownUsual}: </span>{duration(h.ownMedianMs, t.lang)}</p>
          </li>
        ))}
      </ul>
    );
  }
  if (flag.type === 'score_jump' && typeof e.score === 'number') {
    const prior: any[] = Array.isArray(e.prior) ? e.prior : [];
    return (
      <div className="space-y-2" data-testid="integrity-rule-facts">
        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-1 text-sm">
          <Row label={t.thisTest} value={pct(e.score, t.lang)} />
          <Row label={t.earlierAverage} value={pct(e.priorMean, t.lang)} />
          <Row label={t.jump} value={t.points(e.jump)} />
        </dl>
        {prior.length > 0 && (
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{t.earlierTests}</h3>
            <ul className="mt-1 space-y-1 text-sm text-slate-700">
              {prior.map((p, i) => <li key={i}><bdi>{p.title ?? p.attemptId}</bdi> · {pct(p.score, t.lang)} · {when(p.at, t, { dateStyle: 'medium' })}</li>)}
            </ul>
          </div>
        )}
      </div>
    );
  }
  if (flag.type === 'paste' && Array.isArray(e.answers)) {
    return (
      <ul className="space-y-2" data-testid="integrity-rule-facts">
        {e.answers.map((a: any, i: number) => (
          <li key={i} className={box}>
            <p className="font-semibold text-slate-900">{qName(a.questionId) ?? a.questionId}</p>
            <p><span className="text-slate-500">{t.facts.pasteChars}: </span>{a.pasteChars}</p>
            <p><span className="text-slate-500">{t.facts.pastes}: </span>{a.pastes}</p>
            {a.answerLength != null && <p><span className="text-slate-500">{t.answerLength}: </span>{a.answerLength}</p>}
          </li>
        ))}
      </ul>
    );
  }
  if (flag.type === 'auto_closed' && flag.source === 'platform_lock') {
    const cause = e.why ?? e.cause;
    return (
      <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-1 text-sm" data-testid="integrity-rule-facts">
        {cause && <Row label={t.closeCause} value={t.cause[cause] ?? cause} />}
        {e.closedAt && <Row label={t.closedAt} value={when(e.closedAt, t)} />}
        {typeof e.closes === 'number' && <Row label={t.closes} value={e.closes} />}
      </dl>
    );
  }
  return null; // tab_leave: the facts and the times away below are its evidence
}

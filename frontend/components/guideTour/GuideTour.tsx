import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiRequest, getSessionUser, SESSION_CHANGED_EVENT } from '../../services/apiService';
import {
  findFirst, GUIDE_START_EVENT, guideRoleOf, loadLang, loadState, pageOffered, saveLang, saveState, setGuideTourActive, setGuideTourEnabled, STEPS,
  STORAGE_KEY, tourHidden, UI_LANG_EVENT, type GuideLang, type GuideRole, type RoleState, type Step,
} from './steps';

// Guide accounts' guided tour (owner GO, 16 Dec 2026; switch LMS_GUIDE_TOUR, lms-test only; docs/lms/GUIDE_TOUR.md).
// Mounted once for the whole app (index.tsx). For every account that is not one of the three guide accounts it renders nothing and
// sends no request. For a guide account it asks GET /api/guide-tour once per sign-in; when the switch is on it starts the tour the
// first time (per browser), spotlights each step's element with an arrow and a callout in Egyptian Arabic or English (the ع / EN
// button), and leaves a small «ابدأ الجولة» button to start again; the app's Tour / Help & tour buttons start it too. While the tour
// is open the page underneath takes no clicks: Next and Back move between pages with the app's own navigation; nothing is pressed.

const WAIT_MS = 12_000; // how long a step waits for its element before its bubble stays over the page
const BLUE = '#0056D2';
const AMBER = '#B45309';
const DIM = 'rgba(7,21,48,.62)';
const FONT_AR = '"Noto Sans Arabic", "Segoe UI", Tahoma, system-ui, sans-serif';
const FONT_EN = 'Inter, "Segoe UI", system-ui, sans-serif';

const UI: Record<GuideLang, { step: (i: number, n: number) => string; look: string; next: string; finish: string; back: string; skip: string; close: string; start: string; other: string; otherLabel: string }> = {
  ar: {
    step: (i, n) => `الخطوة ${i.toLocaleString('ar-EG')} من ${n.toLocaleString('ar-EG')}`, look: 'للعرض بس · ', next: 'التالي ←', finish: 'إنهاء', back: '→ السابق',
    skip: 'تخطّي الجولة', close: 'إغلاق الجولة', start: 'ابدأ الجولة', other: 'EN', otherLabel: 'English',
  },
  en: {
    step: (i, n) => `Step ${i} of ${n}`, look: 'Look only · ', next: 'Next →', finish: 'Finish', back: '← Back',
    skip: 'Skip tour', close: 'Close the tour', start: 'Start the tour', other: 'ع', otherLabel: 'العربية',
  },
};

type Rect = { left: number; top: number; width: number; height: number };
const sameRect = (a: Rect | null, b: Rect | null) =>
  a === b || (!!a && !!b && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1);

/** The visible part of an element, in viewport pixels; null when it is entirely off screen. */
function visibleRect(el: HTMLElement): Rect | null {
  const r = el.getBoundingClientRect();
  const left = Math.max(0, r.left), top = Math.max(0, r.top);
  const right = Math.min(window.innerWidth, r.right), bottom = Math.min(window.innerHeight, r.bottom);
  if (right - left < 2 || bottom - top < 2) return null;
  return { left, top, width: right - left, height: bottom - top };
}

const pageNow = () => { try { return document.body.getAttribute('data-enara-page') || ''; } catch { return ''; } };
const menuNow = () => { try { return document.body.getAttribute('data-enara-menu'); } catch { return null; } };

const KEYFRAMES = `@keyframes guideTourPulse{0%{box-shadow:0 0 0 0 rgba(245,179,1,.75)}70%{box-shadow:0 0 0 12px rgba(245,179,1,0)}100%{box-shadow:0 0 0 0 rgba(245,179,1,0)}}
@keyframes guideTourIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){.guide-tour-anim{animation:none!important;transition:none!important}}`;

const GuideTourInner: React.FC = () => {
  const [role, setRole] = useState<GuideRole | null>(null);
  const [on, setOn] = useState(false);
  const [st, setSt] = useState<RoleState | null>(null);
  const [lang, setLangState] = useState<GuideLang>(loadLang);

  // Who is signed in, and whether the server has the tour on for them. Other accounts: nothing, no request.
  useEffect(() => {
    let seq = 0;
    const check = () => {
      const my = ++seq;
      const r = guideRoleOf(getSessionUser()?.email);
      setRole(r);
      if (!r) { setOn(false); return; }
      apiRequest<{ on?: boolean }>('GET', '/api/guide-tour')
        .then((res) => { if (my === seq) setOn(res?.on === true); })
        .catch(() => { if (my === seq) setOn(false); });
    };
    check();
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === 'enara_user' || e.key === 'enara_token') check(); };
    window.addEventListener(SESSION_CHANGED_EVENT, check);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(SESSION_CHANGED_EVENT, check); window.removeEventListener('storage', onStorage); };
  }, []);
  useEffect(() => { setGuideTourEnabled(!!(role && on)); return () => setGuideTourEnabled(false); }, [role, on]);

  // The place in the tour; the first time in this browser the tour opens by itself.
  useEffect(() => {
    if (!role || !on) { setSt(null); return; }
    let s = loadState(role);
    if (!s.offered && !tourHidden()) { s = { i: 0, open: true, offered: true }; saveState(role, s); }
    setSt(s);
  }, [role, on]);

  // One language on screen at a time: the tour's ع / EN button, or the app's own (it sends UI_LANG_EVENT).
  const setLang = useCallback((l: GuideLang) => { saveLang(l); setLangState(l); }, []);
  useEffect(() => {
    const onLang = (e: Event) => { const l = (e as CustomEvent).detail; if (l === 'ar' || l === 'en') setLang(l); };
    window.addEventListener(UI_LANG_EVENT, onLang);
    return () => window.removeEventListener(UI_LANG_EVENT, onLang);
  }, [setLang]);

  const update = useCallback((next: RoleState) => { if (role) { saveState(role, next); setSt(next); } }, [role]);
  const steps: Step[] = role ? STEPS[role] : [];
  const open = !!(st?.open && role && on);
  const i = st?.i ?? 0;
  const step = open ? steps[i] : undefined;
  const dir = useRef(1); // the way the tour is moving: a page the menu does not offer is passed over in this direction

  useEffect(() => { setGuideTourActive(open); return () => setGuideTourActive(false); }, [open]);

  const finish = useCallback(() => { if (st) update({ ...st, open: false, i: 0 }); }, [st, update]);
  const next = useCallback(() => { dir.current = 1; if (st) (st.i >= steps.length - 1 ? finish() : update({ ...st, i: st.i + 1 })); }, [st, steps.length, finish, update]);
  const back = useCallback(() => { dir.current = -1; if (st && st.i > 0) update({ ...st, i: st.i - 1 }); }, [st, update]);
  const restart = useCallback(() => { dir.current = 1; if (role) update({ i: 0, open: true, offered: true }); }, [role, update]);

  // The app's Tour / Help & tour buttons (ProductTour hands over to this tour for the guide accounts).
  useEffect(() => {
    if (!role || !on) return;
    window.addEventListener(GUIDE_START_EVENT, restart);
    return () => window.removeEventListener(GUIDE_START_EVENT, restart);
  }, [role, on, restart]);

  // Entering a step: pass over a page the menu does not offer; otherwise open the step's page, then wait for its element.
  const [rect, setRect] = useState<Rect | null>(null);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!step || !st || !role) return;
    if (!pageOffered(step.page, menuNow())) {
      const j = st.i + dir.current;
      if (j < 0) update({ ...st, i: 0 });
      else if (j >= steps.length) finish();
      else update({ ...st, i: j });
      return;
    }
    setRect(null);
    setWaiting(true);
    if (pageNow() !== step.page) window.dispatchEvent(new CustomEvent('enara-navigate', { detail: { page: step.page } }));
    const started = Date.now();
    let scrolled = false;
    const tick = () => {
      const el = pageNow() === step.page || !pageNow() ? findFirst(step.targets) : null;
      if (el) {
        // A tall element shows from its top (the bubble then sits at the bottom of the screen); others are centred.
        const show = () => { try { el.scrollIntoView({ block: el.getBoundingClientRect().height > window.innerHeight * 0.6 ? 'start' : 'center', inline: 'nearest' }); } catch { /* old browser */ } };
        if (!scrolled) { scrolled = true; show(); }
        let r = visibleRect(el);
        if (!r) { show(); r = visibleRect(el); }
        setRect((prev) => (sameRect(prev, r) ? prev : r));
        setWaiting(false);
        return;
      }
      setRect(null);
      if (Date.now() - started > WAIT_MS) setWaiting(false);
    };
    tick();
    const timer = window.setInterval(tick, 300);
    const onMove = () => tick();
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => { window.clearInterval(timer); window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const rtl = lang === 'ar';
  // Keys: Esc skips; the arrow that points forward in the bubble's direction is "next".
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
      else if (e.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) next();
      else if (e.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, next, back, finish, rtl]);

  // Another tab moved the tour (same browser): follow it.
  useEffect(() => {
    if (!role) return;
    const onStorage = (e: StorageEvent) => { if (e.key === STORAGE_KEY && on) setSt(loadState(role)); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [role, on]);

  // The bubble's size, for placing it beside the spotlight.
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [bubbleH, setBubbleH] = useState(190);
  useLayoutEffect(() => {
    const h = bubbleRef.current?.offsetHeight;
    if (h && Math.abs(h - bubbleH) > 2) setBubbleH(h);
  });
  useEffect(() => { if (open) bubbleRef.current?.querySelector<HTMLButtonElement>('[data-testid="guide-tour-next"]')?.focus({ preventScroll: true }); }, [open, i]);

  if (!role || !on || !st) return null;
  const t = UI[lang];
  const font = rtl ? FONT_AR : FONT_EN;

  if (!open) {
    if (tourHidden()) return null;
    return createPortal(
      <button type="button" onClick={restart} data-testid="guide-tour-restart" dir={rtl ? 'rtl' : 'ltr'} lang={lang}
        style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 1000, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px',
          borderRadius: 999, border: `1px solid ${BLUE}`, background: '#fff', color: BLUE, font: `600 13px/1.2 ${font}`, boxShadow: '0 4px 14px rgba(7,21,48,.18)', cursor: 'pointer' }}>
        <span aria-hidden="true">✦</span> {t.start}
      </button>,
      document.body,
    );
  }
  if (!step) return null;

  // ---------- placement: below or above the spotlight when there is room, else beside it (wide screens), else docked at the bottom
  const vw = window.innerWidth, vh = window.innerHeight;
  const phone = vw < 640;
  const W = phone ? vw - 24 : Math.min(400, vw - 32);
  const H = bubbleH;
  const gap = 16, edge = 12;
  const tone = step.warn ? AMBER : BLUE;
  let box: React.CSSProperties;
  let arrow: { side: 'top' | 'bottom' | 'left' | 'right'; at: number } | null = null;
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
  if (rect) {
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const below = vh - (rect.top + rect.height), above = rect.top;
    const hLeft = clamp(cx - W / 2, edge, vw - W - edge);
    if (below >= H + gap + edge) { box = { left: hLeft, top: rect.top + rect.height + gap }; arrow = { side: 'top', at: clamp(cx - hLeft, 22, W - 22) }; }
    else if (above >= H + gap + edge) { box = { left: hLeft, top: rect.top - gap - H }; arrow = { side: 'bottom', at: clamp(cx - hLeft, 22, W - 22) }; }
    else if (!phone && vw - (rect.left + rect.width) >= W + gap + edge) { const tp = clamp(cy - H / 2, edge, vh - H - edge); box = { left: rect.left + rect.width + gap, top: tp }; arrow = { side: 'left', at: clamp(cy - tp, 22, H - 22) }; }
    else if (!phone && rect.left >= W + gap + edge) { const tp = clamp(cy - H / 2, edge, vh - H - edge); box = { left: rect.left - gap - W, top: tp }; arrow = { side: 'right', at: clamp(cy - tp, 22, H - 22) }; }
    else box = { left: (vw - W) / 2, bottom: edge };
  } else {
    box = { left: (vw - W) / 2, top: Math.max(edge, (vh - H) / 2) };
  }
  const arrowStyle: React.CSSProperties | null = arrow && {
    position: 'absolute', width: 16, height: 16, background: '#fff', transform: 'rotate(45deg)',
    borderTop: arrow.side === 'top' || arrow.side === 'left' ? `3px solid ${tone}` : undefined,
    borderLeft: arrow.side === 'top' || arrow.side === 'left' ? `3px solid ${tone}` : undefined,
    borderBottom: arrow.side === 'bottom' || arrow.side === 'right' ? `3px solid ${tone}` : undefined,
    borderRight: arrow.side === 'bottom' || arrow.side === 'right' ? `3px solid ${tone}` : undefined,
    ...(arrow.side === 'top' ? { top: -10, left: arrow.at - 8, transform: 'rotate(45deg)' } : {}),
    ...(arrow.side === 'bottom' ? { bottom: -10, left: arrow.at - 8 } : {}),
    ...(arrow.side === 'left' ? { left: -10, top: arrow.at - 8, transform: 'rotate(-45deg)' } : {}),
    ...(arrow.side === 'right' ? { right: -10, top: arrow.at - 8, transform: 'rotate(-45deg)' } : {}),
  };
  // Count only the steps this account's menu offers, so the numbers have no gaps.
  const menu = menuNow();
  const shown = steps.filter((s) => pageOffered(s.page, menu));
  const last = i === steps.length - 1;
  const btn: React.CSSProperties = { font: `700 14px/1.2 ${font}`, borderRadius: 10, padding: '9px 14px', cursor: 'pointer' };
  const text = rtl ? step.ar : step.en;

  return createPortal(
    <div data-testid="guide-tour-layer" style={{ position: 'fixed', inset: 0, zIndex: 1000 }}>
      <style>{KEYFRAMES}</style>
      {/* The page underneath takes no clicks while the tour is open. */}
      <div aria-hidden="true" style={{ position: 'absolute', inset: 0, background: rect ? 'transparent' : DIM }} />
      {rect && (
        <div aria-hidden="true" className="guide-tour-anim" data-testid="guide-tour-spot"
          style={{ position: 'fixed', left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12, borderRadius: 12,
            boxShadow: `0 0 0 9999px ${DIM}`, outline: `3px solid ${step.warn ? '#F59E0B' : '#F5B301'}`, outlineOffset: 0, pointerEvents: 'none', transition: 'all .25s ease' }}>
          <div className="guide-tour-anim" style={{ position: 'absolute', inset: 0, borderRadius: 12, animation: 'guideTourPulse 1.6s ease-out infinite' }} />
        </div>
      )}
      <div ref={bubbleRef} role="dialog" aria-modal="true" aria-labelledby="guide-tour-text" data-testid="guide-tour" data-step={step.id} data-lang={lang}
        dir={rtl ? 'rtl' : 'ltr'} lang={lang} className="guide-tour-anim"
        style={{ position: 'fixed', ...box, width: W, boxSizing: 'border-box', background: '#fff', color: '#0f172a', borderRadius: 16, padding: phone ? 14 : 18,
          border: `3px solid ${tone}`, boxShadow: '0 18px 50px rgba(7,21,48,.35)', font: `400 15px/1.7 ${font}`, textAlign: rtl ? 'right' : 'left', animation: 'guideTourIn .2s ease-out' }}>
        {arrowStyle && <span aria-hidden="true" data-testid="guide-tour-arrow" style={arrowStyle} />}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span data-testid="guide-tour-count" style={{ font: `700 12px/1.4 ${font}`, color: tone }}>
            {step.warn ? t.look : ''}{t.step(shown.indexOf(step) + 1, shown.length)}
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <button type="button" onClick={() => setLang(rtl ? 'en' : 'ar')} data-testid="guide-tour-lang" lang={rtl ? 'en' : 'ar'} aria-label={t.otherLabel}
              style={{ minWidth: 36, minHeight: 28, border: '1px solid #cbd5e1', borderRadius: 999, background: '#fff', color: '#334155', font: `700 12px/1 ${rtl ? FONT_EN : FONT_AR}`, cursor: 'pointer', padding: '4px 8px' }}>
              {t.other}
            </button>
            <button type="button" onClick={finish} aria-label={t.close} style={{ border: 0, background: 'transparent', color: '#64748b', font: `400 20px/1 ${font}`, cursor: 'pointer', padding: 2 }}>×</button>
          </span>
        </div>
        <p id="guide-tour-text" data-testid="guide-tour-text" style={{ margin: '8px 0 0', font: `600 ${phone ? 15 : 16}px/1.75 ${font}` }}>
          {text}{waiting && !rect && step.targets ? ' …' : ''}
        </p>
        <div aria-hidden="true" style={{ marginTop: 12, height: 4, borderRadius: 4, background: '#e2e8f0', overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${((shown.indexOf(step) + 1) / Math.max(1, shown.length)) * 100}%`, background: tone, transition: 'width .25s' }} />
        </div>
        <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={next} data-testid="guide-tour-next" style={{ ...btn, border: 0, background: tone, color: '#fff' }}>{last ? t.finish : t.next}</button>
            {i > 0 && <button type="button" onClick={back} data-testid="guide-tour-back" style={{ ...btn, border: '1px solid #cbd5e1', background: '#fff', color: '#334155' }}>{t.back}</button>}
          </div>
          {!last && <button type="button" onClick={finish} data-testid="guide-tour-skip" style={{ ...btn, border: 0, background: 'transparent', color: '#64748b', padding: '9px 4px' }}>{t.skip}</button>}
        </div>
      </div>
    </div>,
    document.body,
  );
};

/** A fault in the tour never takes the page down with it: the tour just disappears. */
class TourBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.warn('[guide-tour] stopped:', e); setGuideTourActive(false); setGuideTourEnabled(false); }
  render() { return this.state.failed ? null : this.props.children; }
}

export const GuideTour: React.FC = () => <TourBoundary><GuideTourInner /></TourBoundary>;

export default GuideTour;

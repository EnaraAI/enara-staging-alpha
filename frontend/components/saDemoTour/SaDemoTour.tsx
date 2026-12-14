import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiRequest, getSessionUser, SESSION_CHANGED_EVENT } from '../../services/apiService';
import {
  atStepPath, findFirst, findTarget, loadState, onOpenPage, saDemoRoleOf, saveState, setSaDemoTourActive, STEPS, STORAGE_KEY, tourHidden,
  type RoleState, type SaDemoRole, type Step,
} from './steps';

// Saudi demo guided tour (owner, 14 Dec 2026; switch saDemoTour = LMS_SA_DEMO_TOUR, lms-test only; docs/saudi/SA_DEMO_TOUR.md).
// Mounted once for the whole app (index.tsx). For every account that is not one of the two demo accounts it renders nothing and
// sends no request. For the demo accounts it asks GET /api/sa-demo-tour once per sign-in; when the switch is on it starts the tour
// the first time (per browser), spotlights each step's element with an arrow and an Arabic callout, and offers a small
// «ابدأ الجولة» button to start again. While the tour is open the page underneath takes no clicks: Next / Back do the moving.

const WAIT_MS = 12_000; // how long a step waits for its element before its bubble stays in the centre
const BLUE = '#0056D2';
const AMBER = '#B45309';
const DIM = 'rgba(7,21,48,.62)';
const FONT = '"Noto Sans Arabic", "Segoe UI", Tahoma, system-ui, sans-serif';
const ar = (n: number) => n.toLocaleString('ar-SA');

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

/** Moves the browser to where the step lives. Returns false when the page is about to reload (nothing more to do here). */
function goToStep(step: Step): boolean {
  const here = window.location.pathname;
  if (!atStepPath(step, here) && !onOpenPage(step, here)) {
    const inSa = /^\/sa(\/|$)/.test(here);
    if (step.path === '/' || !inSa) { window.location.assign(step.path); return false; }
    // Inside /sa the Saudi tools route themselves on popstate: no reload.
    window.history.pushState({}, '', step.path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  if (step.path === '/' && step.page) window.dispatchEvent(new CustomEvent('enara-navigate', { detail: { page: step.page } }));
  return true;
}

const KEYFRAMES = `@keyframes saTourPulse{0%{box-shadow:0 0 0 0 rgba(245,179,1,.75)}70%{box-shadow:0 0 0 12px rgba(245,179,1,0)}100%{box-shadow:0 0 0 0 rgba(245,179,1,0)}}
@keyframes saTourIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){.sa-tour-anim{animation:none!important;transition:none!important}}`;

const SaDemoTourInner: React.FC = () => {
  const [role, setRole] = useState<SaDemoRole | null>(null);
  const [on, setOn] = useState(false);
  const [st, setSt] = useState<RoleState | null>(null);

  // Who is signed in, and whether the server has the tour on for them. Other accounts: nothing, no request.
  useEffect(() => {
    let seq = 0;
    const check = () => {
      const my = ++seq;
      const r = saDemoRoleOf(getSessionUser()?.email);
      setRole(r);
      if (!r) { setOn(false); return; }
      apiRequest<{ on?: boolean }>('GET', '/api/sa-demo-tour')
        .then((res) => { if (my === seq) setOn(res?.on === true); })
        .catch(() => { if (my === seq) setOn(false); });
    };
    check();
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === 'enara_user' || e.key === 'enara_token') check(); };
    window.addEventListener(SESSION_CHANGED_EVENT, check);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(SESSION_CHANGED_EVENT, check); window.removeEventListener('storage', onStorage); };
  }, []);

  // The place in the tour; the first time in this browser the tour opens by itself.
  useEffect(() => {
    if (!role || !on) { setSt(null); return; }
    let s = loadState(role);
    if (!s.offered && !tourHidden()) { s = { i: 0, open: true, offered: true }; saveState(role, s); }
    setSt(s);
  }, [role, on]);

  const update = useCallback((next: RoleState) => { if (role) { saveState(role, next); setSt(next); } }, [role]);
  const steps = role ? STEPS[role] : [];
  const open = !!(st?.open && role && on);
  const i = st?.i ?? 0;
  const step = open ? steps[i] : undefined;

  useEffect(() => { setSaDemoTourActive(open); return () => setSaDemoTourActive(false); }, [open]);

  // Entering a step: go to its page, then wait for its element (clicking its "open" element once when needed).
  const [rect, setRect] = useState<Rect | null>(null);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!step) return;
    setRect(null);
    setWaiting(true);
    if (!goToStep(step)) return;
    const started = Date.now();
    let opened = false;
    let scrolled = false;
    const tick = () => {
      const el = findTarget(step);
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
      const here = window.location.pathname;
      if (step.open && !opened && (onOpenPage(step, here) || (!step.sub && atStepPath(step, here)))) {
        const o = findFirst(step.open);
        if (o) { opened = true; o.click(); }
      }
      if (Date.now() - started > WAIT_MS) setWaiting(false);
    };
    tick();
    const timer = window.setInterval(tick, 300);
    const onMove = () => tick();
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => { window.clearInterval(timer); window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true); };
  }, [step]);

  const finish = useCallback(() => { if (st) update({ ...st, open: false, i: 0 }); }, [st, update]);
  const next = useCallback(() => { if (st) (st.i >= steps.length - 1 ? finish() : update({ ...st, i: st.i + 1 })); }, [st, steps.length, finish, update]);
  const back = useCallback(() => { if (st && st.i > 0) update({ ...st, i: st.i - 1 }); }, [st, update]);
  const restart = useCallback(() => { if (st) update({ i: 0, open: true, offered: true }); }, [st, update]);

  // Keys: Esc skips; in right-to-left, the left arrow is "next".
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
      else if (e.key === 'ArrowLeft') next();
      else if (e.key === 'ArrowRight') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, next, back, finish]);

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
  useEffect(() => { if (open) bubbleRef.current?.querySelector<HTMLButtonElement>('[data-testid="sa-tour-next"]')?.focus({ preventScroll: true }); }, [open, i]);

  if (!role || !on || !st) return null;

  if (!open) {
    if (tourHidden()) return null;
    return createPortal(
      <button type="button" onClick={restart} data-testid="sa-tour-restart" dir="rtl" lang="ar"
        style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 1000, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 12px',
          borderRadius: 999, border: `1px solid ${BLUE}`, background: '#fff', color: BLUE, font: `600 13px/1.2 ${FONT}`, boxShadow: '0 4px 14px rgba(7,21,48,.18)', cursor: 'pointer' }}>
        <span aria-hidden="true">✦</span> ابدأ الجولة
      </button>,
      document.body,
    );
  }
  if (!step) return null;

  // ---------- placement: below or above the spotlight when there is room, else beside it (wide screens), else docked at the bottom
  const vw = window.innerWidth, vh = window.innerHeight;
  const phone = vw < 640;
  const W = phone ? vw - 24 : Math.min(380, vw - 32);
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
    else if (!phone && vw - (rect.left + rect.width) >= W + gap + edge) { const t = clamp(cy - H / 2, edge, vh - H - edge); box = { left: rect.left + rect.width + gap, top: t }; arrow = { side: 'left', at: clamp(cy - t, 22, H - 22) }; }
    else if (!phone && rect.left >= W + gap + edge) { const t = clamp(cy - H / 2, edge, vh - H - edge); box = { left: rect.left - gap - W, top: t }; arrow = { side: 'right', at: clamp(cy - t, 22, H - 22) }; }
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
  const last = i === steps.length - 1;
  const btn: React.CSSProperties = { font: `700 14px/1.2 ${FONT}`, borderRadius: 10, padding: '9px 14px', cursor: 'pointer' };

  return createPortal(
    <div data-testid="sa-tour-layer" style={{ position: 'fixed', inset: 0, zIndex: 1000 }}>
      <style>{KEYFRAMES}</style>
      {/* The page underneath takes no clicks while the tour is open. */}
      <div aria-hidden="true" style={{ position: 'absolute', inset: 0, background: rect ? 'transparent' : DIM }} />
      {rect && (
        <div aria-hidden="true" className="sa-tour-anim" data-testid="sa-tour-spot"
          style={{ position: 'fixed', left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12, borderRadius: 12,
            boxShadow: `0 0 0 9999px ${DIM}`, outline: `3px solid ${step.warn ? '#F59E0B' : '#F5B301'}`, outlineOffset: 0, pointerEvents: 'none', transition: 'all .25s ease' }}>
          <div className="sa-tour-anim" style={{ position: 'absolute', inset: 0, borderRadius: 12, animation: 'saTourPulse 1.6s ease-out infinite' }} />
        </div>
      )}
      <div ref={bubbleRef} role="dialog" aria-modal="true" aria-labelledby="sa-tour-text" data-testid="sa-tour" data-step={step.id} dir="rtl" lang="ar"
        className="sa-tour-anim"
        style={{ position: 'fixed', ...box, width: W, boxSizing: 'border-box', background: '#fff', color: '#0f172a', borderRadius: 16, padding: phone ? 14 : 18,
          border: `3px solid ${tone}`, boxShadow: '0 18px 50px rgba(7,21,48,.35)', font: `400 15px/1.7 ${FONT}`, textAlign: 'right', animation: 'saTourIn .2s ease-out' }}>
        {arrowStyle && <span aria-hidden="true" data-testid="sa-tour-arrow" style={arrowStyle} />}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span data-testid="sa-tour-count" style={{ font: `700 12px/1.4 ${FONT}`, color: tone }}>
            {step.warn ? 'للعرض فقط · ' : ''}الخطوة {ar(i + 1)} من {ar(steps.length)}
          </span>
          <button type="button" onClick={finish} aria-label="إغلاق الجولة" style={{ border: 0, background: 'transparent', color: '#64748b', font: `400 20px/1 ${FONT}`, cursor: 'pointer', padding: 2 }}>×</button>
        </div>
        <p id="sa-tour-text" data-testid="sa-tour-text" style={{ margin: '8px 0 0', font: `600 ${phone ? 15 : 16}px/1.75 ${FONT}` }}>
          {step.text}{waiting && !rect && step.targets ? ' …' : ''}
        </p>
        <div aria-hidden="true" style={{ marginTop: 12, height: 4, borderRadius: 4, background: '#e2e8f0', overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${((i + 1) / steps.length) * 100}%`, background: tone, marginInlineStart: 0, transition: 'width .25s' }} />
        </div>
        <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={next} data-testid="sa-tour-next" style={{ ...btn, border: 0, background: tone, color: '#fff' }}>{last ? 'إنهاء' : 'التالي ←'}</button>
            {i > 0 && <button type="button" onClick={back} data-testid="sa-tour-back" style={{ ...btn, border: '1px solid #cbd5e1', background: '#fff', color: '#334155' }}>→ السابق</button>}
          </div>
          {!last && <button type="button" onClick={finish} data-testid="sa-tour-skip" style={{ ...btn, border: 0, background: 'transparent', color: '#64748b', padding: '9px 4px' }}>تخطّي الجولة</button>}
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
  componentDidCatch(e: unknown) { console.warn('[sa-demo-tour] stopped:', e); setSaDemoTourActive(false); }
  render() { return this.state.failed ? null : this.props.children; }
}

export const SaDemoTour: React.FC = () => <TourBoundary><SaDemoTourInner /></TourBoundary>;

export default SaDemoTour;

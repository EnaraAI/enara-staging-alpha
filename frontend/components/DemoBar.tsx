import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { DEMO_CHANGED_EVENT, demoHeartbeat, endDemo, getSessionUser, isDemoSession, switchDemoRole, type DemoRole } from '../services/apiService';
import { uiRoleFor } from '../services/roleRouting';
import { LIVE_CALL_EVENT, liveCallOpen } from '../services/liveCallUi';
import { DemoBarView } from './DemoBarView';

// Shown on every screen of a partner demo: which role you're in, switching
// roles inside the same demo school, and ending it (its data is deleted).
// Keeps the demo alive while the page is open; once the browser closes, the
// server wipes it a few minutes later.
const UI_ROLE_KEY = 'enara_ui_role';

export const DemoBar: React.FC = () => {
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(isDemoSession);
  // A demo can start after this bar mounted (one click on the demo page).
  useEffect(() => {
    const update = () => setDemo(isDemoSession());
    window.addEventListener(DEMO_CHANGED_EVENT, update);
    return () => window.removeEventListener(DEMO_CHANGED_EVENT, update);
  }, []);
  const role = getSessionUser()?.role as DemoRole | undefined;
  // During a live call the bar sat on the answer box and Send (owner's phone test, 12 Dec 2026): it folds into a small tab on the
  // side, and opens from there when wanted.
  const [inCall, setInCall] = useState(liveCallOpen);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const update = () => { setInCall(liveCallOpen()); setOpened(false); };
    window.addEventListener(LIVE_CALL_EVENT, update);
    return () => window.removeEventListener(LIVE_CALL_EVENT, update);
  }, []);

  useEffect(() => {
    if (!demo) return;
    const beat = () =>
      demoHeartbeat().catch((e: any) => {
        if (e?.status === 401 || e?.status === 410) {
          void endDemo().finally(() => window.location.assign('/demo?ended=1'));
        }
      });
    void beat();
    const timer = setInterval(beat, 60_000);
    return () => clearInterval(timer);
  }, [demo]);

  if (!demo || !role) return null;

  const switchTo = async (next: DemoRole) => {
    if (next === role || busy) return;
    setBusy(true);
    try {
      const user = await switchDemoRole(next);
      const ui = uiRoleFor(user.role, next === 'student' ? 'student' : 'admin');
      try { if (ui) localStorage.setItem(UI_ROLE_KEY, ui); } catch { /* storage unavailable */ }
      window.location.assign('/');
    } catch {
      setBusy(false);
    }
  };

  const end = async () => {
    setBusy(true);
    await endDemo();
    window.location.assign('/demo?ended=1');
  };

  return createPortal(<DemoBarView role={role} busy={busy} folded={inCall && !opened} inCall={inCall} onOpen={() => setOpened(true)} onFold={() => setOpened(false)} onSwitch={switchTo} onEnd={end} />, document.body);
};

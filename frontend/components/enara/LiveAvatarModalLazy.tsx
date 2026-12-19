// Speed (lms-speed-3): the live call (Anam SDK, LiveKit, ElevenLabs; about 0.8 MB of script) loads the first
// time the call is opened, not with the page that offers it. Once opened it stays mounted, exactly as before.
import React, { useEffect, useState } from 'react';
import { relayBase } from '../../services/relay';
import { avatarFetch } from '../../services/apiService';

type Props = React.ComponentProps<typeof import('./LiveAvatarModal').LiveAvatarModal>;
const Modal = React.lazy(() => import('./LiveAvatarModal').then((m) => ({ default: m.LiveAvatarModal })));

export const LiveAvatarModal: React.FC<Props> = (props) => {
  const [opened, setOpened] = useState(props.isOpen);
  useEffect(() => { if (props.isOpen) setOpened(true); }, [props.isOpen]);
  // The modal checks Enara's relay when it mounts, so a call can use it at once; keep that early check.
  useEffect(() => { void relayBase(); }, []);
  // ourVoice: wake the teacher's voice while the student is still on the lesson page (its GPU takes about 2 minutes cold), so
  // the call does not start in silence. The server sends at most one wake a minute; nothing waits on it and it never fails the page.
  // mainWake (7 Dec 2026): the same request wakes the main tutor model (our Gemma, which draws the board), and again when the learner
  // opens the call screen (the server sends at most one wake a minute; only while a learner is on the page, never on a schedule).
  useEffect(() => { if (props.isStudent) void avatarFetch('/warm', { method: 'POST' }).catch(() => undefined); }, [props.isStudent]);
  // Option A (owner, 9 Dec 2026): the page-open wake above also wakes the listening and the live teacher's card (about 70 s cold).
  // The call screen opened: the same wakes again (each at most once a minute on the server).
  useEffect(() => { if (props.isStudent && props.isOpen) void avatarFetch('/warm', { method: 'POST', body: { when: 'call' } }).catch(() => undefined); }, [props.isStudent, props.isOpen]);
  // Accessibility week 2: the floating reader and voice-command bars step aside while the call is open (accessibility.css).
  useEffect(() => {
    const c = document.documentElement.classList;
    c.toggle('a11y-call-open', props.isOpen);
    return () => c.remove('a11y-call-open');
  }, [props.isOpen]);
  if (!opened && !props.isOpen) return null;
  return (
    <React.Suspense fallback={props.isOpen ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 text-white" aria-busy="true">Loading…</div> : null}>
      <Modal {...props} />
    </React.Suspense>
  );
};

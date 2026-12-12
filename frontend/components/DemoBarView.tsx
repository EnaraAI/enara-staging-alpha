import React from 'react';

// The partner demo's bar, without its data (components/DemoBar.tsx holds the session and the actions).
export type DemoBarRole = 'student' | 'teacher' | 'admin';
const LABELS: Record<DemoBarRole, string> = { student: 'Student', teacher: 'Teacher', admin: 'School admin' };

/** The bar itself. `folded`: only a small tab on the side (a live call is open). In a call the opened bar is at the top, away from
 *  the answer box, and can be folded again. */
export const DemoBarView: React.FC<{
  role: DemoBarRole;
  busy: boolean;
  folded: boolean;
  inCall: boolean;
  onOpen: () => void;
  onFold: () => void;
  onSwitch: (r: DemoBarRole) => void;
  onEnd: () => void;
}> = ({ role, busy, folded, inCall, onOpen, onFold, onSwitch, onEnd }) => {
  if (folded) {
    return (
      <button
        type="button"
        data-testid="demo-bar-tab"
        aria-label="Demo controls"
        aria-expanded={false}
        onClick={onOpen}
        className="fixed right-0 top-1/2 -translate-y-1/2 z-[1000] rounded-l-lg bg-slate-900/90 px-1.5 py-3 text-[11px] font-semibold text-white shadow-lg [writing-mode:vertical-rl]"
      >
        Demo
      </button>
    );
  }
  return (
    <div
      role="region"
      aria-label="Demo controls"
      data-testid="demo-bar"
      className={`fixed ${inCall ? 'top-2' : 'bottom-4'} left-1/2 -translate-x-1/2 z-[1000] flex flex-wrap items-center gap-2 rounded-2xl bg-slate-900/95 px-3 py-2 text-sm text-white shadow-xl max-w-[calc(100vw-2rem)]`}
    >
      <span className="px-2 font-semibold">Demo</span>
      <span className="hidden sm:inline text-slate-300 pr-1">Deleted when you close the browser</span>
      <span className="flex rounded-xl bg-slate-800 p-1">
        {(Object.keys(LABELS) as DemoBarRole[]).map((r) => (
          <button
            key={r}
            type="button"
            disabled={busy}
            aria-pressed={r === role}
            onClick={() => onSwitch(r)}
            className={`rounded-lg px-3 py-1.5 font-semibold ${r === role ? 'bg-white text-slate-900' : 'text-slate-200 hover:bg-slate-700'}`}
          >
            {LABELS[r]}
          </button>
        ))}
      </span>
      <button type="button" disabled={busy} onClick={onEnd} className="rounded-lg border border-slate-600 px-3 py-1.5 font-semibold hover:bg-slate-800">
        End demo
      </button>
      {inCall && (
        <button type="button" data-testid="demo-bar-fold" aria-label="Hide demo controls" onClick={onFold} className="rounded-lg px-2 py-1.5 font-semibold text-slate-300 hover:bg-slate-800">
          Hide
        </button>
      )}
    </div>
  );
};

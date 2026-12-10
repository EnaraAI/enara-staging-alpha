import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AlertCircle, CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import { toast, ToastMessage } from '../services/toastService';

// Short light notes at the top centre, just under the header, so they never
// cover the page title, the search or the user's name. At most two at a time,
// the same note is never stacked twice, and server wording ("not found",
// "Request failed (500)") is replaced with plain words.
export const MAX_VISIBLE = 2;
const TECHNICAL = /^(not found|request failed|internal server error|failed to fetch|network ?error|bad request|forbidden|unauthorized|\[object|error:|typeerror|syntaxerror)/i;

export function plainMessage(t: Pick<ToastMessage, 'type' | 'message'>): string {
  const m = (t.message || '').trim();
  if (t.type === 'error' && (!m || TECHNICAL.test(m) || m.length > 160)) return 'Something went wrong. Try again in a moment.';
  return m.length > 160 ? `${m.slice(0, 157)}…` : m;
}

// Confirmations go quickly; problems stay a little longer to be read.
export function hideAfter(t: Pick<ToastMessage, 'type' | 'duration'>): number {
  return t.type === 'success' || t.type === 'info' ? 3000 : Math.max(t.duration || 6000, 6000);
}

const ICON = {
  error: { Icon: AlertCircle, color: 'text-rose-600' },
  success: { Icon: CheckCircle2, color: 'text-emerald-600' },
  warning: { Icon: AlertTriangle, color: 'text-amber-600' },
  info: { Icon: Info, color: 'text-sky-600' },
};

export const NoteList: React.FC<{ notes: ToastMessage[]; onClose: (id: string) => void }> = ({ notes, onClose }) => (
  <div className="fixed top-[84px] inset-x-0 z-[9999] flex flex-col items-center gap-2 px-4 pointer-events-none" role="region" aria-label="Notifications">
    <AnimatePresence>
      {notes.map((item) => {
        const { Icon, color } = ICON[item.type] || ICON.info;
        const message = plainMessage(item);
        return (
          <motion.div
            key={item.id}
            layout
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
            data-note={item.type}
            role={item.type === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto flex items-center gap-2.5 w-fit max-w-[min(34rem,100%)] pl-3 pr-1.5 py-1.5 rounded-2xl bg-white border border-slate-200 shadow-md shadow-slate-900/10 text-sm text-slate-800"
          >
            <Icon className={`w-[18px] h-[18px] shrink-0 ${color}`} aria-hidden="true" />
            <p className="m-0 min-w-0 py-0.5 leading-snug">
              <span className="font-semibold">{item.title}</span>
              {message && <span className="text-slate-500"> · {message}</span>}
            </p>
            <button
              onClick={() => onClose(item.id)}
              className="shrink-0 text-slate-400 hover:text-slate-700 p-1 rounded-md hover:bg-slate-900/5"
              aria-label="Close notification"
            >
              <X className="w-4 h-4" />
            </button>
          </motion.div>
        );
      })}
    </AnimatePresence>
  </div>
);

export const ToastContainer: React.FC = () => {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const removeToast = (id: string) => setToasts((prev) => prev.filter((t) => t.id !== id));

  useEffect(() => {
    const unsubscribe = toast.subscribe((newToast) => {
      setToasts((prev) => {
        const same = (t: ToastMessage) => t.type === newToast.type && t.title === newToast.title && t.message === newToast.message;
        return [...prev.filter((t) => !same(t)), newToast].slice(-MAX_VISIBLE);
      });
      if (newToast.duration !== 0) setTimeout(() => removeToast(newToast.id), hideAfter(newToast));
    });
    return () => unsubscribe();
  }, []);

  if (toasts.length === 0) return null;
  return <NoteList notes={toasts} onClose={removeToast} />;
};

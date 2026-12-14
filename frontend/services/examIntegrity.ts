// Exam integrity (anti-cheating track A, docs/lms/ANTI_CHEAT.md): what the exam page records while a student works on an attempt,
// sent to POST /api/me/exam-integrity/events in small batches. Only for schools with the switch on (the start-attempt response says
// `integrity.enabled`). Timestamps and counts only: never an answer, never pasted or copied text (its length only). No camera, no
// microphone, no screen capture. The device is a random id this browser keeps for ENARA (the server stores only a hash of it).

export type IntegrityEventType =
  | 'attempt_opened' | 'question_opened' | 'question_answered' | 'page_hidden' | 'page_visible'
  | 'window_blur' | 'window_focus' | 'paste' | 'copy' | 'attempt_closed';

export interface IntegrityEvent {
  type: IntegrityEventType;
  at: number;
  seq: number;
  questionId?: string;
  awayMs?: number;
  textLength?: number;
  answerLength?: number;
}

export interface IntegrityBatch { attemptId: string; device: string; pageId: string; sentAt: number; framed: boolean; events: IntegrityEvent[] }

/** What the sender says: 'ok' (stored), 'retry' (keep the events for the next try), 'stop' (switch off, attempt closed: record nothing more). */
export type SendResult = 'ok' | 'retry' | 'stop';
export type Sender = (batch: IntegrityBatch, opts: { final: boolean }) => Promise<SendResult>;

type Listener = (e: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
interface EventTargetLike { addEventListener(type: string, fn: Listener, opts?: boolean | AddEventListenerOptions): void; removeEventListener(type: string, fn: Listener, opts?: boolean | EventListenerOptions): void }
export interface RecorderEnv {
  doc: EventTargetLike & { visibilityState: string };
  win: EventTargetLike & { getSelection?: () => { toString(): string } | null };
  framed: boolean;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (id: unknown) => void;
  deviceId: () => string;
  randomId: () => string;
}

/** Send when this many events wait, or every FLUSH_MS. A batch never holds more than MAX_BATCH (the server's limit). */
export const FLUSH_AT = 20;
export const FLUSH_MS = 10_000;
export const MAX_BATCH = 50;
/** Events kept in memory while the network is down, at most (the oldest go first). */
export const MAX_QUEUE = 500;
/** A written answer is recorded once typing pauses this long (with its length). */
export const ANSWER_SETTLE_MS = 2_500;

const DEVICE_KEY = 'enara_exam_device';
const randomId = () => {
  try { if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID(); } catch { /* fall through */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
};

/** The browser's random ENARA device id (kept in localStorage; a new one when storage is unavailable). */
export function browserDeviceId(): string {
  try {
    const have = localStorage.getItem(DEVICE_KEY);
    if (have && /^[A-Za-z0-9-]{8,64}$/.test(have)) return have;
    const id = randomId();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return randomId();
  }
}

export function browserEnv(): RecorderEnv {
  let framed = false;
  try { framed = window.self !== window.top; } catch { framed = true; }
  return {
    doc: document,
    win: window,
    framed,
    now: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    deviceId: browserDeviceId,
    randomId,
  };
}

const QUESTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const qid = (id: string | null | undefined) => (id && QUESTION_ID.test(id) ? id : undefined);

/** The question an element belongs to: the nearest [data-integrity-q]. */
function questionOf(target: unknown): string | undefined {
  const el = target as { closest?: (s: string) => { getAttribute(n: string): string | null } | null } | null;
  if (!el || typeof el.closest !== 'function') return undefined;
  return qid(el.closest('[data-integrity-q]')?.getAttribute('data-integrity-q'));
}
const isAnswerField = (target: unknown) => {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  return !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable === true);
};

export interface IntegrityRecorder {
  /** A question was shown (one-question pages) or came into view (one-page tests). Repeats of the current question are ignored. */
  questionOpened(questionId: string): void;
  /** An answer was chosen (`answerLength` undefined: recorded now) or written (its length: recorded once typing pauses). */
  questionAnswered(questionId: string, answerLength?: number): void;
  /** Ends recording: attempt_closed, then everything left is sent (keepalive). */
  stop(reason?: 'submitted' | 'left'): void;
  /** For tests and diagnostics: events not sent yet. */
  pending(): number;
  readonly active: boolean;
}

export function createIntegrityRecorder(attemptId: string, send: Sender, env: RecorderEnv = browserEnv()): IntegrityRecorder {
  const pageId = env.randomId();
  const device = env.deviceId();
  let seq = 0;
  let queue: IntegrityEvent[] = [];
  let inFlight: IntegrityEvent[] = [];
  let sending = false;
  let active = true;
  let current: string | undefined;
  let hiddenAt: number | null = null;
  let blur: { at: number; questionId?: string } | null = null;
  let timer: unknown = null;
  const settle = new Map<string, { id: unknown; length: number }>();

  const push = (e: Omit<IntegrityEvent, 'seq' | 'at'> & { at?: number }) => {
    if (!active) return;
    queue.push({ ...e, at: e.at ?? env.now(), seq: seq++ });
    if (queue.length > MAX_QUEUE) queue = queue.slice(queue.length - MAX_QUEUE);
    if (queue.length >= FLUSH_AT) void flush(false);
    else schedule();
  };

  const schedule = () => {
    if (timer !== null || !active) return;
    timer = env.setTimer(() => { timer = null; void flush(false); }, FLUSH_MS);
  };

  async function flush(final: boolean): Promise<void> {
    if (timer !== null) { env.clearTimer(timer); timer = null; }
    // The last flush also resends what is still on its way (the page may close before it lands; the server stores each event once).
    if (final) {
      const all = [...inFlight, ...queue];
      queue = [];
      for (let i = 0; i < all.length; i += MAX_BATCH) {
        const chunk = all.slice(i, i + MAX_BATCH);
        const result = await send(batchOf(chunk), { final: true }).catch(() => 'retry' as const);
        if (result === 'stop') { shutDown(); return; }
        // Still recording (the page was only hidden): what did not get through waits for the next try.
        if (result === 'retry' && active) { queue = [...chunk, ...queue].slice(-MAX_QUEUE); schedule(); }
      }
      return;
    }
    if (sending || !queue.length) return;
    sending = true;
    try {
      while (queue.length && active) {
        inFlight = queue.slice(0, MAX_BATCH);
        queue = queue.slice(inFlight.length);
        const result = await send(batchOf(inFlight), { final: false }).catch(() => 'retry' as const);
        if (result === 'stop') { shutDown(); return; }
        if (result === 'retry') { queue = [...inFlight, ...queue].slice(-MAX_QUEUE); inFlight = []; schedule(); return; }
        inFlight = [];
      }
    } finally {
      sending = false;
    }
  }

  const batchOf = (events: IntegrityEvent[]): IntegrityBatch => ({ attemptId, device, pageId, sentAt: env.now(), framed: env.framed, events });

  // --- page events
  const onVisibility = () => {
    if (env.doc.visibilityState === 'hidden') {
      if (hiddenAt !== null) return;
      blur = null; // the hidden period covers a blur just before it (switching tabs fires both)
      hiddenAt = env.now();
      push({ type: 'page_hidden', at: hiddenAt, questionId: current });
      void flush(true); // the page may not come back (closed, killed by the phone)
    } else if (hiddenAt !== null) {
      const now = env.now();
      push({ type: 'page_visible', at: now, questionId: current, awayMs: Math.max(0, now - hiddenAt) });
      hiddenAt = null;
    }
  };
  const onBlur = () => {
    if (env.doc.visibilityState === 'hidden' || blur) return;
    blur = { at: env.now(), questionId: current };
  };
  const onFocus = () => {
    if (!blur) return;
    const now = env.now();
    push({ type: 'window_blur', at: blur.at, questionId: blur.questionId });
    push({ type: 'window_focus', at: now, questionId: blur.questionId, awayMs: Math.max(0, now - blur.at) });
    blur = null;
  };
  const onPaste = (e: { target?: unknown; clipboardData?: { getData(t: string): string } | null }) => {
    if (!isAnswerField(e.target)) return;
    let length = 0;
    try { length = e.clipboardData?.getData('text/plain')?.length ?? 0; } catch { length = 0; }
    push({ type: 'paste', questionId: questionOf(e.target) ?? current, textLength: length });
  };
  const onCopy = (e: { target?: unknown }) => {
    let length = 0;
    try {
      const t = e.target as { selectionStart?: number | null; selectionEnd?: number | null } | null;
      if (t && typeof t.selectionStart === 'number' && typeof t.selectionEnd === 'number') length = Math.abs(t.selectionEnd - t.selectionStart);
      if (!length) length = env.win.getSelection?.()?.toString().length ?? 0;
    } catch { length = 0; }
    push({ type: 'copy', questionId: questionOf(e.target) ?? current, textLength: length });
  };
  const onPageHide = () => { void flush(true); };
  // Working on a question (a click, a tap or the keyboard inside it) makes it the current one, on one-page tests too.
  const onInteract = (e: { target?: unknown }) => { const id = questionOf(e.target); if (id) api.questionOpened(id); };

  env.doc.addEventListener('visibilitychange', onVisibility);
  env.doc.addEventListener('paste', onPaste, true);
  env.doc.addEventListener('copy', onCopy, true);
  env.win.addEventListener('pagehide', onPageHide);
  env.doc.addEventListener('focusin', onInteract, true);
  env.doc.addEventListener('pointerdown', onInteract, true);
  // Inside an LMS frame (Moodle) a click on the LMS page around the frame blurs it: only visibility counts there.
  if (!env.framed) { env.win.addEventListener('blur', onBlur); env.win.addEventListener('focus', onFocus); }

  const removeListeners = () => {
    env.doc.removeEventListener('visibilitychange', onVisibility);
    env.doc.removeEventListener('paste', onPaste, true);
    env.doc.removeEventListener('copy', onCopy, true);
    env.win.removeEventListener('pagehide', onPageHide);
    env.doc.removeEventListener('focusin', onInteract, true);
    env.doc.removeEventListener('pointerdown', onInteract, true);
    if (!env.framed) { env.win.removeEventListener('blur', onBlur); env.win.removeEventListener('focus', onFocus); }
  };
  const settleAll = () => {
    for (const [questionId, s] of settle) { env.clearTimer(s.id); push({ type: 'question_answered', questionId, answerLength: s.length }); }
    settle.clear();
  };
  const shutDown = () => {
    for (const s of settle.values()) env.clearTimer(s.id);
    settle.clear();
    if (timer !== null) { env.clearTimer(timer); timer = null; }
    active = false;
    queue = [];
    inFlight = [];
    removeListeners();
  };

  const api: IntegrityRecorder = {
    questionOpened(questionId) {
      const id = qid(questionId);
      if (!id || id === current) return;
      current = id;
      push({ type: 'question_opened', questionId: id });
    },
    questionAnswered(questionId, answerLength) {
      const id = qid(questionId);
      if (!id || !active) return;
      if (answerLength === undefined) { push({ type: 'question_answered', questionId: id }); return; }
      const prev = settle.get(id);
      if (prev) env.clearTimer(prev.id);
      const length = Math.max(0, Math.floor(answerLength));
      settle.set(id, { length, id: env.setTimer(() => { settle.delete(id); push({ type: 'question_answered', questionId: id, answerLength: length }); }, ANSWER_SETTLE_MS) });
    },
    stop(reason = 'left') {
      if (!active) return;
      settleAll();
      // A hidden or blurred period still open (time ran out while away) stays open: it ends with the attempt.
      if (blur && hiddenAt === null) push({ type: 'window_blur', at: blur.at, questionId: blur.questionId });
      blur = null;
      push({ type: 'attempt_closed', questionId: reason === 'submitted' ? undefined : current });
      removeListeners();
      active = false;
      void flush(true);
    },
    pending: () => queue.length + inFlight.length,
    get active() { return active; },
  };

  push({ type: 'attempt_opened' });
  // A page that opens already hidden (a background tab) starts hidden.
  if (env.doc.visibilityState === 'hidden') onVisibility();
  return api;
}

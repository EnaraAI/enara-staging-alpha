import { SERVER_ONLY_EVENT_TYPES, type ExamEventType } from './models';

// One attempt's events in numbers (pure): what the review page shows and what the rules read (step 2).
//
// Away periods: a hidden page (page_hidden ... page_visible) and a blurred window (window_blur ... window_focus) are each one
// "leave"; a period still open when the events end lasts until the attempt ended (or the last event). Time on a question for the
// speed rule is measured from when it was first shown to its first answer, minus the time away in between: on a one-page test
// several questions may be on screen at once, so this errs on the long side (never makes an answer look faster than it was).

export interface SummaryEvent { type: ExamEventType; at: Date | string; seq: number; pageId: string; questionId?: string | null; awayMs?: number | null; textLength?: number | null; answerLength?: number | null; deviceHash?: string }

export interface QuestionSummary {
  questionId: string;
  firstOpenedAt: string | null;
  firstAnsweredAt: string | null;
  lastAnsweredAt: string | null;
  /** First shown to first answer, minus time away in between (ms); null without an answer. */
  viewToAnswerMs: number | null;
  leaves: number;
  awayMs: number;
  pastes: number;
  pasteChars: number;
  copies: number;
  /** Written answers: the length when last recorded. */
  answerLength: number | null;
}

export interface AttemptSummary {
  events: number;
  pages: number;
  devices: number;
  leaves: number;
  hiddenLeaves: number;
  blurLeaves: number;
  awayMs: number;
  longestAwayMs: number;
  pastes: number;
  pasteChars: number;
  copies: number;
  firstEventAt: string | null;
  lastEventAt: string | null;
  questions: QuestionSummary[];
  /** Each time away, in time order (at most MAX_PERIODS): the review page's timeline and the tab_leave rule. */
  periods: AwayPeriod[];
}

export interface AwayPeriod { from: string; to: string; ms: number; kind: 'hidden' | 'blur'; questionId: string | null; open: boolean }
export const MAX_PERIODS = 200;

const ms = (d: Date | string) => new Date(d).getTime();
const iso = (n: number | null) => (n === null ? null : new Date(n).toISOString());

export function summarizeEvents(events: SummaryEvent[], opts: { endAt?: Date | string | null } = {}): AttemptSummary {
  // The server's own events (the in-platform lock's automatic close) are no page and no device: left out of the summary.
  const sorted = events.filter((e) => !SERVER_ONLY_EVENT_TYPES.includes(e.type)).sort((a, b) => ms(a.at) - ms(b.at) || (a.pageId === b.pageId ? a.seq - b.seq : 0));
  const q = new Map<string, QuestionSummary & { _open: number | null; _ans: number | null; _last: number | null }>();
  const Q = (id: string) => {
    let s = q.get(id);
    if (!s) { s = { questionId: id, firstOpenedAt: null, firstAnsweredAt: null, lastAnsweredAt: null, viewToAnswerMs: null, leaves: 0, awayMs: 0, pastes: 0, pasteChars: 0, copies: 0, answerLength: null, _open: null, _ans: null, _last: null }; q.set(id, s); }
    return s;
  };
  const out: AttemptSummary = { events: events.length, pages: 0, devices: 0, leaves: 0, hiddenLeaves: 0, blurLeaves: 0, awayMs: 0, longestAwayMs: 0, pastes: 0, pasteChars: 0, copies: 0, firstEventAt: null, lastEventAt: null, questions: [], periods: [] };
  if (!sorted.length) return out;
  out.firstEventAt = iso(ms(sorted[0].at));
  out.lastEventAt = iso(ms(sorted[sorted.length - 1].at));
  out.pages = new Set(sorted.map((e) => e.pageId)).size;
  out.devices = new Set(sorted.map((e) => e.deviceHash).filter(Boolean)).size;
  const attemptOpenedAt = ms(sorted[0].at);
  const endAt = opts.endAt ? Math.max(ms(opts.endAt), ms(sorted[sorted.length - 1].at)) : ms(sorted[sorted.length - 1].at);
  // Away periods, per page: [start, end, questionId].
  const away: { from: number; to: number; questionId: string | null; kind: 'hidden' | 'blur'; open: boolean }[] = [];
  const byPage = new Map<string, SummaryEvent[]>();
  for (const e of sorted) { const l = byPage.get(e.pageId) ?? []; l.push(e); byPage.set(e.pageId, l); }
  for (const list of byPage.values()) {
    let current: string | null = null;
    let hidden: { at: number; q: string | null } | null = null;
    let blur: { at: number; q: string | null } | null = null;
    const close = (start: { at: number; q: string | null }, at: number, awayMs: number | null | undefined, kind: 'hidden' | 'blur', open = false) => {
      const dur = Math.max(0, typeof awayMs === 'number' ? awayMs : at - start.at);
      away.push({ from: start.at, to: start.at + dur, questionId: start.q, kind, open });
      out.leaves += 1; out[kind === 'hidden' ? 'hiddenLeaves' : 'blurLeaves'] += 1; out.awayMs += dur; out.longestAwayMs = Math.max(out.longestAwayMs, dur);
      if (start.q) { const s = Q(start.q); s.leaves += 1; s.awayMs += dur; }
    };
    for (const e of list) {
      const at = ms(e.at);
      const id = e.questionId ?? null;
      switch (e.type) {
        case 'question_opened':
          if (id) { current = id; const s = Q(id); if (s._open === null) s._open = at; }
          break;
        case 'question_answered':
          if (id) {
            const s = Q(id);
            if (s._ans === null) s._ans = at;
            s._last = at;
            if (typeof e.answerLength === 'number') s.answerLength = e.answerLength;
          }
          break;
        case 'page_hidden':
          if (!hidden) hidden = { at, q: id ?? current };
          blur = null;
          break;
        case 'page_visible':
          if (hidden) { close(hidden, at, e.awayMs, 'hidden'); hidden = null; }
          break;
        case 'window_blur':
          if (!hidden && !blur) blur = { at, q: id ?? current };
          break;
        case 'window_focus':
          if (blur) { close(blur, at, e.awayMs, 'blur'); blur = null; }
          break;
        case 'paste':
          out.pastes += 1; out.pasteChars += e.textLength ?? 0;
          if (id ?? current) { const s = Q((id ?? current)!); s.pastes += 1; s.pasteChars += e.textLength ?? 0; }
          break;
        case 'copy':
          out.copies += 1;
          if (id ?? current) Q((id ?? current)!).copies += 1;
          break;
        default:
          break;
      }
    }
    // Still away when the events end: until the attempt ended.
    if (hidden) close(hidden, endAt, null, 'hidden', true);
    if (blur) close(blur, endAt, null, 'blur', true);
  }
  const awayBetween = (from: number, to: number) => away.reduce((n, p) => n + Math.max(0, Math.min(to, p.to) - Math.max(from, p.from)), 0);
  out.questions = [...q.values()].map((s) => {
    const opened = s._open ?? (s._ans !== null ? attemptOpenedAt : null);
    const viewToAnswerMs = s._ans !== null && opened !== null ? Math.max(0, s._ans - opened - awayBetween(opened, s._ans)) : null;
    const { _open, _ans, _last, ...rest } = s; // eslint-disable-line @typescript-eslint/no-unused-vars
    return { ...rest, firstOpenedAt: iso(s._open), firstAnsweredAt: iso(s._ans), lastAnsweredAt: iso(s._last), viewToAnswerMs };
  }).sort((a, b) => (a.firstOpenedAt ?? '9').localeCompare(b.firstOpenedAt ?? '9') || a.questionId.localeCompare(b.questionId));
  out.periods = away.sort((a, b) => a.from - b.from).slice(0, MAX_PERIODS)
    .map((p) => ({ from: iso(p.from)!, to: iso(p.to)!, ms: p.to - p.from, kind: p.kind, questionId: p.questionId, open: p.open }));
  return out;
}

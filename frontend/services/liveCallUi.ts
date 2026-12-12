// Small rules of the live call's screen (owner's phone test, 12 Dec 2026; docs/avatar/PLAN_LIVE_CALL_FIXES.md, P2 and P3).

// P2. "Your teacher is getting ready": the server sends {wait: 'voice'} for ANY sentence whose audio is not ready after 1.5 s, also
// while the tutor is still saying the sentence before it, so the notice came up in the middle of the call and covered the words.
// It is for the voice waking up at the start of a call only: shown before the tutor's first sound, and never after it.
export interface PreparingState {
  /** The notice is on screen. */
  shown: boolean;
  /** The tutor has been heard in this call (first audio, first sentence sent to the avatar, or a sentence finished). */
  heard: boolean;
}
export const PREPARING_START: PreparingState = { shown: false, heard: false };

/** One line of the reply stream. */
export function preparingAfterLine(state: PreparingState, line: Record<string, unknown>): PreparingState {
  if (typeof line.audio === 'string' || typeof line.avatar === 'number' || typeof line.said === 'number' || typeof line.avatar_s === 'number') {
    return state.heard && !state.shown ? state : { shown: false, heard: true };
  }
  if (line.wait === 'voice') return state.heard || state.shown ? state : { shown: true, heard: false };
  return state;
}
/** The reply ended, failed or was replaced by a new turn: nothing is being waited for any more. `replied`: the tutor's reply came
 *  whole, so the tutor has had its first words whatever the stream's lines said (second check, same day: the notice was still seen
 *  while the tutor was thinking in later turns). */
export function preparingAfterTurn(state: PreparingState, replied = false): PreparingState {
  if (replied && !state.heard) return { shown: false, heard: true };
  return state.shown ? { ...state, shown: false } : state;
}
/** A sentence of the tutor started to play (or to be said in the room): the tutor has been heard. */
export function preparingAfterSpeech(state: PreparingState): PreparingState {
  return state.heard && !state.shown ? state : { shown: false, heard: true };
}

// P3. The partner demo's bar sat on the answer box and Send during a call. While a live call is open the bar folds into a small tab
// on the side of the screen. The call marks itself on <body> and tells listeners with this event.
export const LIVE_CALL_EVENT = 'enara-live-call';
const LIVE_CALL_ATTR = 'data-enara-live-call';
export function markLiveCall(open: boolean): void {
  if (typeof document === 'undefined') return;
  if (open) document.body.setAttribute(LIVE_CALL_ATTR, '1');
  else document.body.removeAttribute(LIVE_CALL_ATTR);
  window.dispatchEvent(new Event(LIVE_CALL_EVENT));
}
export function liveCallOpen(): boolean {
  return typeof document !== 'undefined' && document.body.getAttribute(LIVE_CALL_ATTR) === '1';
}

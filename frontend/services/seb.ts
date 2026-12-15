// Locked exam (anti-cheating step 7; backend services/lockedExam.ts, docs/lms/LOCKED_EXAM_SEB.md).
// Inside Safe Exam Browser (SEB) the page forwards SEB's JavaScript API values (SafeExamBrowser.security.configKey and
// .browserExamKey: SHA256 of the page URL + the key, computed by SEB) with the exam's requests, because SEB on iOS does not
// add its X-SafeExamBrowser-* headers to the page's own fetches. Outside SEB nothing is sent. Nothing here is secret.

type SebSecurity = { configKey?: string; browserExamKey?: string; updateKeys?: (cb: () => void) => void };
const sebSecurity = (): SebSecurity | null => {
  try {
    return ((window as unknown as { SafeExamBrowser?: { security?: SebSecurity } }).SafeExamBrowser?.security) ?? null;
  } catch {
    return null;
  }
};

// The URL the page was opened with (SEB computes the keys for the page it loaded; the app may change the address later).
const BOOT_HREF = typeof window !== 'undefined' ? window.location.href : '';

const HEX64 = /^[0-9a-f]{64}$/i;
const usable = (k: unknown): k is string => typeof k === 'string' && HEX64.test(k);

/** Whether this page runs inside Safe Exam Browser (its JavaScript API, or its user agent). */
export function inSafeExamBrowser(): boolean {
  if (sebSecurity()) return true;
  try { return /\bSEB\//.test(navigator.userAgent); } catch { return false; }
}

let refreshed: Promise<void> | null = null;
let refreshedFor = '';
/** Asks SEB to compute the keys for the current address (once per address; at most 3 seconds). */
function refreshKeys(sec: SebSecurity): Promise<void> {
  const href = window.location.href;
  if (refreshed && refreshedFor === href) return refreshed;
  refreshedFor = href;
  refreshed = new Promise<void>((resolve) => {
    if (typeof sec.updateKeys !== 'function') return resolve();
    const t = setTimeout(resolve, 3000);
    try { sec.updateKeys(() => { clearTimeout(t); resolve(); }); } catch { clearTimeout(t); resolve(); }
  });
  return refreshed;
}

const b64url = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The header value for an exam request inside SEB (null outside SEB, or when SEB has no keys yet). */
export async function sebPageHeader(): Promise<string | null> {
  const sec = sebSecurity();
  if (!sec) return null;
  await refreshKeys(sec);
  const ck = sec.configKey;
  const bek = sec.browserExamKey;
  if (!usable(ck) && !usable(bek)) return null;
  const urls = [...new Set([window.location.href, BOOT_HREF].filter(Boolean))];
  return b64url(JSON.stringify({ urls, ck: usable(ck) ? ck.toLowerCase() : undefined, bek: usable(bek) ? bek.toLowerCase() : undefined }));
}

export const SEB_PAGE_HEADER = 'X-Enara-Seb-Page';

/** The exam requests that carry the SEB values (the server gates exactly these: start, save, submit, conversation, speaking). */
export const isExamRequest = (path: string) => /^\/api\/me\/assignments\/[^/]+(\/|$)/.test(path);

// Read with patterns, not URLSearchParams: SEB may append the link's query to the start URL with '&' or with a second '?'.
const EXAM_IN_ADDRESS = /[?&]exam=(asg-[0-9a-f-]{36})(?=$|[&?#])/i;
const CODE_IN_ADDRESS = /[?&#]hc=([A-Za-z0-9_-]{43})(?=$|[&?#])/;
const LANG_IN_ADDRESS = /[?&#]ul=(ar|en)(?=$|[&?#])/;
/** The assignment the address asks to open (?exam=<id>, SEB's start page), or null. */
export function examFromAddress(): string | null {
  try {
    return EXAM_IN_ADDRESS.exec(window.location.search)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * An LMS student's way into SEB (they have no ENARA password): "Open in Safe Exam Browser" adds a one-time "Open in new
 * tab" code to the seb(s):// link after '??'; SEB (startURLAppendQueryParameter, iOS) appends it to the start URL, and the
 * page trades it once for the student's session. Null unless the address has both the exam and a code.
 */
export function sebHandoffFromAddress(): { examId: string; code: string; lang: 'ar' | 'en' | null } | null {
  try {
    const examId = examFromAddress();
    const where = window.location.search + window.location.hash;
    const code = CODE_IN_ADDRESS.exec(where)?.[1];
    const lang = (LANG_IN_ADDRESS.exec(where)?.[1] as 'ar' | 'en' | undefined) ?? null;
    return examId && code ? { examId, code, lang } : null;
  } catch {
    return null;
  }
}

/**
 * The seb(s):// link with a one-time code SEB appends to the start URL (backend sebSettings: startURLAppendQueryParameter),
 * and the student's language, so a code that no longer works is explained in it (the page has no session yet).
 */
export const sebLinkWithCode = (openInSebUrl: string, code: string, lang: 'ar' | 'en' = 'en') => `${openInSebUrl}??hc=${encodeURIComponent(code)}&ul=${lang}`;

// Opening SEB by itself (the owner, 14 Dec 2026): when the locked exam's page loads outside SEB, the page follows the seb(s)://
// link at once, with no click; where SEB is installed (a school-managed device) the student does nothing. If nothing happens
// within SEB_AUTO_OPEN_WAIT_MS the usual box shows (download + open). It tries once per exam per tab every two minutes: a
// reload or Back does not try again and again, and on iPhone Safari shows an error box when SEB is not installed.
export const SEB_AUTO_OPEN_WAIT_MS = 3500;
export const SEB_AUTO_OPEN_EVERY_MS = 2 * 60 * 1000;
const AUTO_KEY = (assignmentId: string) => `enara_seb_auto_${assignmentId}`;
type SmallStore = Pick<Storage, 'getItem' | 'setItem'>;
const tabStore = (): SmallStore | null => { try { return window.sessionStorage; } catch { return null; } };
const triedHere = new Map<string, number>();

/** Whether to open SEB by itself for this exam now (and remember that it tried). Never inside SEB. */
export function shouldAutoOpenSeb(assignmentId: string, opts: { store?: SmallStore | null; now?: number; inSeb?: boolean } = {}): boolean {
  if (opts.inSeb ?? inSafeExamBrowser()) return false;
  const now = opts.now ?? Date.now();
  const store = opts.store === undefined ? tabStore() : opts.store;
  const tries = [triedHere.get(assignmentId)];
  try { const saved = store?.getItem(AUTO_KEY(assignmentId)); if (saved) tries.push(Number(saved)); } catch { /* storage blocked: memory only */ }
  if (tries.some((t) => typeof t === 'number' && Number.isFinite(t) && now - t >= 0 && now - t < SEB_AUTO_OPEN_EVERY_MS)) return false;
  triedHere.set(assignmentId, now);
  try { store?.setItem(AUTO_KEY(assignmentId), String(now)); } catch { /* memory only */ }
  return true;
}

/**
 * iPad or iPhone (iPadOS also says "Macintosh", but has a touch screen). Only SEB for iOS passes the one-time code to the exam
 * page (startURLAppendQueryParameter), so only there can a student who came from the LMS sign in inside SEB.
 */
export function onAppleMobile(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> | undefined = typeof navigator === 'undefined' ? undefined : navigator): boolean {
  if (!nav) return false;
  return /\b(iPad|iPhone|iPod)\b/.test(nav.userAgent) || (/\bMacintosh\b/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1);
}

/** Forgets the tries (tests). */
export const resetSebAutoOpen = () => triedHere.clear();

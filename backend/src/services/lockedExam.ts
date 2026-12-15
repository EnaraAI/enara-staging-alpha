import { createHash } from 'crypto';
import type { Request } from 'express';
import { getConfig } from '../config/env';
import { AppError } from '../middleware/errorHandler';
import type { IAssignment, ILockedExam } from '../models/Assignment';

// Locked exam (anti-cheating track C, step 7; docs/lms/LOCKED_EXAM_SEB.md): a teacher marks an assignment
// "امتحان مقفول / Locked exam" and the server lets a student start, save or submit it only from Safe Exam Browser
// (SEB) opened with this exam's settings. The check is SEB's own (https://safeexambrowser.org/developer/seb-config-key.html):
//   X-SafeExamBrowser-ConfigKeyHash = SHA256(absolute request URL + Config Key)
//   X-SafeExamBrowser-RequestHash   = SHA256(absolute request URL + Browser Exam Key)
// or the same two hashes from SEB's JavaScript API (SafeExamBrowser.security.configKey / .browserExamKey, computed by SEB
// for the page URL), which the exam page forwards because SEB on iOS does not add the headers to the page's own fetches.
// The Config Key is computed here from the .seb file ENARA serves for the exam, exactly as SEB computes it (SEB-JSON of the
// settings, SHA256), so the teacher does not have to paste anything. Switch: LMS_LOCKED_EXAM_ENABLED (off = no exam is locked).
// Never a lock-out (owner decision, 15 Dec 2026): a request without SEB is not refused. The student takes the exam under the
// in-platform lock instead (services/platformLock.ts: the rules first, heartbeats, leaving the page closes it, the teacher reopens),
// enforced by the server; the attempt records which mode was used (examModes). Teachers are offered "Locked exam" only when the
// director says SEB is installed on the school's devices (Institution.examSettings.sebInstalled).

export function lockedExamOn(source: NodeJS.ProcessEnv = process.env): boolean {
  return String(source.LMS_LOCKED_EXAM_ENABLED ?? '').trim().toLowerCase() === 'true';
}

/** Whether this assignment is locked right now (the switch is on and the teacher turned it on). */
export function isLocked(a: Pick<IAssignment, 'lockedExam'> | null | undefined): boolean {
  return lockedExamOn() && a?.lockedExam?.enabled === true;
}

// ---------------------------------------------------------------------------------------------------------------------
// SEB settings, the plist file and the Config Key.

export type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };
export type PlistDict = { [key: string]: PlistValue };

const isDict = (v: PlistValue): v is PlistDict => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The settings of the exam's .seb file. Only plain types (string, integer, boolean, array, dict): no data or date. */
export function sebSettings(origin: string, assignmentId: string, opts: { microphone?: boolean } = {}): PlistDict {
  const o = origin.replace(/\/+$/, '');
  return {
    // Where SEB opens: the exam page (the student signs in there if needed), and the address that closes SEB.
    startURL: `${o}/?exam=${encodeURIComponent(assignmentId)}`,
    quitURL: `${o}/?seb_quit=1`,
    // A student who came from the LMS has no ENARA password: "Open in Safe Exam Browser" adds a one-time sign-in code to
    // the seb(s):// link after '??', which SEB appends to the start URL (SEB for iOS; frontend services/seb.ts).
    startURLAppendQueryParameter: true,
    // The Browser Exam Key and the Config Key are sent (headers and JavaScript API), with the modern web view.
    sendBrowserExamKey: true,
    browserWindowWebView: 3,
    // As Moodle's "configure manually": cookies kept, the settings window closed to the student.
    examSessionClearCookiesOnStart: false,
    allowPreferencesWindow: false,
    // Leaving SEB is allowed (it is the student's device); reload is allowed so a slow page never locks anyone out.
    allowQuit: true,
    browserWindowAllowReload: true,
    showReloadButton: true,
    showTaskBar: true,
    showTime: true,
    allowSpellCheck: false,
    // A speaking exam needs the microphone; nothing else does. No camera.
    browserMediaCaptureCamera: false,
    browserMediaCaptureMicrophone: opts.microphone === true,
    URLFilterEnable: false,
    URLFilterEnableContentFilter: false,
  };
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function plistValueXml(v: PlistValue, indent: string): string {
  if (typeof v === 'string') return `${indent}<string>${xmlEscape(v)}</string>`;
  if (typeof v === 'boolean') return `${indent}<${v ? 'true' : 'false'}/>`;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('plist: number must be finite');
    return Number.isInteger(v) ? `${indent}<integer>${v}</integer>` : `${indent}<real>${v}</real>`;
  }
  if (Array.isArray(v)) return v.length ? `${indent}<array>\n${v.map((x) => plistValueXml(x, `${indent}  `)).join('\n')}\n${indent}</array>` : `${indent}<array/>`;
  const keys = sortKeys(Object.keys(v));
  if (!keys.length) return `${indent}<dict/>`;
  return `${indent}<dict>\n${keys.map((k) => `${indent}  <key>${xmlEscape(k)}</key>\n${plistValueXml(v[k], `${indent}  `)}`).join('\n')}\n${indent}</dict>`;
}

/** An unencrypted SEB config file (Apple plist XML), as SEB's own configuration tool writes it. */
export function toPlistXml(settings: PlistDict): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistValueXml(settings, ''),
    '</plist>',
    '',
  ].join('\n');
}

// SEB-JSON key order: "non-localized (culture invariant), non-ASCII value based case insensitive ordering; allowWlan comes
// before allowWLAN". Moodle uses ICU's root collation (Collator('root')); Intl.Collator('und') is the same ICU root order.
const collator = new Intl.Collator('und');
function sortKeys(keys: string[]): string[] {
  return [...keys].sort(collator.compare);
}

// SEB-JSON strings: no escaping beyond what JSON needs, and backslashes are NOT escaped (SEB rule 2).
const BACKSLASH = '';
function jsonString(s: string): string {
  return JSON.stringify(s.split('\\').join(BACKSLASH)).split(BACKSLASH).join('\\');
}

// Empty dictionaries are removed (after their own empty children are removed), as SEB and Moodle do.
function sebJsonValue(v: PlistValue): string | undefined {
  if (typeof v === 'string') return jsonString(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(sebJsonValue).filter((x): x is string => x !== undefined).join(',')}]`;
  const parts: string[] = [];
  for (const k of sortKeys(Object.keys(v))) {
    const inner = sebJsonValue(v[k]);
    if (inner !== undefined) parts.push(`${jsonString(k)}:${inner}`);
  }
  return parts.length ? `{${parts.join(',')}}` : undefined;
}

/** SEB-JSON of a settings dictionary: originatorVersion removed, keys sorted, no whitespace. */
export function sebJson(settings: PlistDict): string {
  const { originatorVersion: _ignored, ...rest } = settings;
  return sebJsonValue(rest) ?? '{}';
}

/** The SEB Config Key of a settings dictionary: SHA256 (lower-case hex) of its SEB-JSON. */
export function sebConfigKey(settings: PlistDict): string {
  if (!isDict(settings)) throw new Error('SEB settings must be a dictionary');
  return sha256Hex(sebJson(settings));
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------------
// Origins, links and the teacher's settings.

/** The site origins a student may use (FRONTEND_URL first, then the CORS list): an exam page URL must be on one of them. */
export function allowedOrigins(): string[] {
  const c = getConfig();
  const out: string[] = [];
  for (const raw of [c.frontendUrl, ...c.corsAllowedOrigins]) {
    try {
      const u = new URL(String(raw));
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !out.includes(u.origin)) out.push(u.origin);
    } catch { /* not a URL: skipped */ }
  }
  return out;
}

/** The origin this request came to, when it is one of the allowed origins; otherwise FRONTEND_URL's. */
export function requestOrigin(req: Request): string {
  const allowed = allowedOrigins();
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase();
  const found = allowed.find((o) => new URL(o).host.toLowerCase() === host);
  return found ?? allowed[0] ?? '';
}

export const SEB_DOWNLOAD_URL = 'https://safeexambrowser.org/download_en.html';

/** The links a student needs: the .seb file over https, and the same file through SEB's own sebs:// scheme (opens SEB). */
export function lockedExamLinks(origin: string, assignmentId: string) {
  const path = `/api/seb/config/${encodeURIComponent(assignmentId)}.seb`;
  const configUrl = `${origin}${path}`;
  return { configUrl, openInSebUrl: configUrl.replace(/^http(s?):\/\//i, 'seb$1://'), downloadUrl: SEB_DOWNLOAD_URL, quitUrl: `${origin}/?seb_quit=1` };
}

/** The Config Keys of ENARA's own .seb file for this exam, one per allowed origin (the start page differs by site). */
export function enaraConfigKeys(a: Pick<IAssignment, 'id' | 'format'>): string[] {
  return allowedOrigins().map((o) => sebConfigKey(sebSettings(o, a.id, { microphone: a.format === 'english_conversation' })));
}

const KEY_RE = /^[0-9a-f]{64}$/;

/** Validates the teacher's lockedExam body. Keys are 64 hex characters (SEB shows them in its configuration tool). */
export function parseLockedExam(raw: unknown, members: string[] | null, current?: ILockedExam | null): ILockedExam {
  if (raw === null || raw === false) return { enabled: false, configKeys: [], browserExamKeys: [], allowedStudentIds: [] };
  if (raw === true) raw = { enabled: true };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('lockedExam is invalid', 400, 'VALIDATION_ERROR');
  const body = raw as Record<string, unknown>;
  const keys = (field: string): string[] => {
    const v = body[field];
    if (v === undefined) return [...((current as unknown as Record<string, string[]> | undefined)?.[field] ?? [])];
    if (!Array.isArray(v) || v.length > 20) throw new AppError(`lockedExam.${field} must be a list of at most 20 keys`, 400, 'VALIDATION_ERROR');
    const out = [...new Set(v.map((k) => String(k).trim().toLowerCase()).filter(Boolean))];
    const bad = out.find((k) => !KEY_RE.test(k));
    if (bad !== undefined) throw new AppError(`lockedExam.${field}: each key is 64 characters, 0-9 and a-f (as Safe Exam Browser shows it)`, 400, 'VALIDATION_ERROR');
    return out;
  };
  let allowedStudentIds = [...(current?.allowedStudentIds ?? [])];
  if (body.allowedStudentIds !== undefined) {
    const v = body.allowedStudentIds;
    if (!Array.isArray(v) || v.length > 500 || v.some((s) => typeof s !== 'string' || !s || s.length > 128)) {
      throw new AppError('lockedExam.allowedStudentIds must be a list of student ids', 400, 'VALIDATION_ERROR');
    }
    allowedStudentIds = [...new Set(v as string[])];
    if (members && allowedStudentIds.some((s) => !members.includes(s))) throw new AppError('Every student let in without Safe Exam Browser must be in the class', 400, 'VALIDATION_ERROR');
  }
  const enabled = body.enabled === undefined ? current?.enabled === true : body.enabled === true;
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new AppError('lockedExam.enabled must be true or false', 400, 'VALIDATION_ERROR');
  return { enabled, configKeys: keys('configKeys'), browserExamKeys: keys('browserExamKeys'), allowedStudentIds };
}

// ---------------------------------------------------------------------------------------------------------------------
// The check on each exam request.

export const SEB_PAGE_HEADER = 'x-enara-seb-page';

interface PageProof { urls: string[]; ck?: string; bek?: string }

/** The exam page's forwarded JavaScript API values (base64url JSON {urls, ck, bek}); anything malformed is ignored. */
export function readPageProof(req: Request): PageProof | null {
  const raw = req.get(SEB_PAGE_HEADER);
  if (!raw || raw.length > 6000) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Record<string, unknown>;
    const urls = Array.isArray(v.urls) ? v.urls.filter((u): u is string => typeof u === 'string' && u.length <= 2000).slice(0, 4) : [];
    const hex = (x: unknown) => (typeof x === 'string' && KEY_RE.test(x.toLowerCase()) ? x.toLowerCase() : undefined);
    return urls.length ? { urls, ck: hex(v.ck), bek: hex(v.bek) } : null;
  } catch {
    return null;
  }
}

/** A page URL is used only if it is on one of the allowed origins; tried as sent and without its #fragment. */
function pageUrlCandidates(urls: string[]): string[] {
  const allowed = allowedOrigins();
  const out: string[] = [];
  for (const raw of urls) {
    let u: URL;
    try { u = new URL(raw); } catch { continue; }
    if (!allowed.includes(u.origin)) continue;
    for (const c of [raw, raw.split('#')[0]]) if (!out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * The absolute URL SEB hashed for this request: the request's own scheme and host, and FRONTEND_URL's, plus the path. Front
 * ends built with VITE_API_URL=/api/railway call /api/railway/<path>, which their proxy forwards here as /api/<path>
 * (frontend/server.ts): that browser URL is tried too.
 */
function requestUrlCandidates(req: Request): string[] {
  const path = req.originalUrl || req.url;
  const paths = /^\/api\//.test(path) ? [path, path.replace(/^\/api\//, '/api/railway/')] : [path];
  const out: string[] = [];
  const add = (c: string) => { if (!out.includes(c)) out.push(c); };
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  for (const p of paths) {
    if (host) {
      for (const proto of [req.protocol, String(req.get('x-forwarded-proto') || '').split(',')[0].trim(), 'https']) {
        if (proto === 'http' || proto === 'https') add(`${proto}://${host}${p}`);
      }
    }
    for (const o of allowedOrigins()) add(`${o}${p}`);
  }
  return out;
}

function anyMatch(candidates: string[], keys: string[], hash: string | undefined): boolean {
  if (!hash) return false;
  const want = hash.toLowerCase();
  return candidates.some((u) => keys.some((k) => sha256Hex(u + k) === want));
}

export type SebCheck =
  | { ok: true; via: 'exception' | 'headers' | 'page' }
  | { ok: false; reason: 'seb_missing' | 'seb_settings_differ' };

/** Whether this request comes from SEB with this exam's settings. Pure: reads the request and the assignment, writes nothing. */
export function checkSeb(req: Request, a: Pick<IAssignment, 'id' | 'format' | 'lockedExam'>, studentId: string): SebCheck {
  const le = a.lockedExam;
  const configKeys = [...enaraConfigKeys(a), ...(le?.configKeys ?? [])];
  const beks = le?.browserExamKeys ?? [];
  // A teacher who listed Browser Exam Keys wants those SEB builds only: the BEK must match too (as Moodle does).
  const ok = (urls: string[], ck: string | undefined, bek: string | undefined) => anyMatch(urls, configKeys, ck) && (!beks.length || anyMatch(urls, beks, bek));

  const headerCk = req.get('x-safeexambrowser-configkeyhash') || undefined;
  const headerBek = req.get('x-safeexambrowser-requesthash') || undefined;
  if (headerCk && ok(requestUrlCandidates(req), headerCk, headerBek)) return { ok: true, via: 'headers' };

  const page = readPageProof(req);
  if (page?.ck && ok(pageUrlCandidates(page.urls), page.ck, page.bek)) return { ok: true, via: 'page' };

  // The teacher's earlier "let this student in without SEB" (kept for old data): not SEB, so the in-platform lock applies.
  if (le?.allowedStudentIds?.includes(studentId)) return { ok: true, via: 'exception' };

  // In SEB (a hash arrived, or SEB's user agent) but with other settings: say so, so the student is not told to install it.
  const inSeb = !!(headerCk || headerBek || page?.ck || page?.bek || /\bSEB\//.test(String(req.get('user-agent') || '')));
  return { ok: false, reason: inSeb ? 'seb_settings_differ' : 'seb_missing' };
}

/** Safe Exam Browser with this exam's settings, verified on this request (the teacher's old exception is not SEB). */
export function sebVerified(req: Request, a: Pick<IAssignment, 'id' | 'format' | 'lockedExam'>, studentId: string): boolean {
  const c = checkSeb(req, a, studentId);
  return c.ok && c.via !== 'exception';
}

// The student's page shows one of them, in the student's language only (fusha Arabic). The Arabic names the buttons in Arabic
// (as the page shows them) and "Safe Exam Browser" once, in brackets, for finding the app in a store. Never a dead end: both say
// the student can continue with the in-platform lock.
export const LOCKED_MESSAGES = {
  seb_missing: {
    ar: 'هذا الامتحان مُعَدّ لمتصفح الامتحانات الآمن (Safe Exam Browser). إن لم يكن المتصفح مثبّتًا على هذا الجهاز، فاضغط «المتابعة بالقفل داخل المنصة»: يبقى الاختبار في هذه الصفحة، ومغادرتها تُغلقه وتُسلّم إجاباتك.',
    en: 'This exam is meant for Safe Exam Browser. If it is not installed on this device, press "Continue with the in-platform lock": the test stays on this page, and leaving the page closes it and submits your answers.',
  },
  seb_settings_differ: {
    ar: 'أنت في متصفح الامتحانات الآمن، لكن بإعدادات غير إعدادات هذا الامتحان. اضغط «افتح في متصفح الامتحانات الآمن» لتحميل إعدادات هذا الامتحان، أو اضغط «المتابعة بالقفل داخل المنصة».',
    en: 'You are in Safe Exam Browser, but with settings that are not this exam\'s. Press "Open in Safe Exam Browser" to load this exam\'s settings, or press "Continue with the in-platform lock".',
  },
} as const;

/**
 * What the exam page shows about Safe Exam Browser (GET /api/me/assignments/:id). allowed: SEB with this exam's settings on this
 * request. Otherwise the page tries SEB first, then offers the in-platform lock (fallback), never a refusal.
 */
export function lockedExamStatus(req: Request, a: Pick<IAssignment, 'id' | 'format' | 'lockedExam'>, studentId: string) {
  if (!isLocked(a)) return null;
  const check = checkSeb(req, a, studentId);
  const verified = check.ok && check.via !== 'exception';
  const reason = verified ? null : check.ok ? 'seb_missing' : check.reason;
  const links = lockedExamLinks(requestOrigin(req), a.id);
  return {
    required: true,
    allowed: verified,
    via: verified ? check.via : null,
    reason,
    fallback: verified ? null : 'platform_lock',
    message: reason ? { ...LOCKED_MESSAGES[reason] } : null,
    ...links,
  };
}

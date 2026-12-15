import { DEVICE, type DeviceConfig } from './device.config';

// Exam integrity, anti-cheating track C step 6: the device flags (docs/lms/EXAM_DEVICE_FLAGS.md; numbers in device.config.ts). Pure.
//
//   two_places   one attempt worked on from two devices AT THE SAME TIME: the work goes back and forth between them, each move
//                quick. One move (a resume on another device) is normal and raises nothing.
//   same_device  one device used for two different students' attempts at the same test: overlapping, back and forth, or one
//                right after the other.
//
// A device is the hash of the random id the browser keeps for ENARA (events.ts deviceHash): never a fingerprint, never an IP.
// The ENARA page inside Moodle and the same page in its own tab may keep two different ids on ONE computer (browsers keep a
// framed page's storage apart), so two devices with the same browser family where one is always framed and the other never are
// treated as one place. Evidence: times, counts, short device labels, attempt and student ids; never answers.

export interface DeviceEvent {
  type: string;
  at: Date | string | number;
  deviceHash: string;
  pageId?: string | null;
  ua?: string | null;
  framed?: boolean | null;
  attemptId?: string;
  studentId?: string;
}

export interface DeviceFlag { type: 'two_places' | 'same_device'; strength: 'low' | 'medium' | 'high'; score: number; reason: { ar: string; en: string }; evidence: Record<string, unknown> }

export interface Run { key: string; from: number; to: number; events: number; answers: number }

const ms = (v: Date | string | number) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : new Date(v).getTime());
const iso = (t: number) => new Date(t).toISOString();
/** A short label for a device in the evidence (the stored value is already a hash). */
export const deviceLabel = (hash: string) => hash.slice(0, 8);

/**
 * The order in which "keys" (devices, or students on one device) were used, as runs of activity. Two kinds of noise are removed
 * before anything is counted: a lone event that is not an answer between two runs of another key (a glance, a screen unlocked),
 * and a very short run right next to another key's run (the two devices' clocks are corrected separately, so their events may be
 * a few seconds out of order). Then neighbouring runs of the same key are joined.
 */
export function runsOf(items: { key: string; t: number; answer?: boolean }[], toleranceMs: number): Run[] {
  const sorted = [...items].filter((x) => Number.isFinite(x.t)).sort((a, b) => a.t - b.t || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  let runs: Run[] = [];
  for (const x of sorted) {
    const last = runs[runs.length - 1];
    if (last && last.key === x.key) { last.to = x.t; last.events += 1; if (x.answer) last.answers += 1; }
    else runs.push({ key: x.key, from: x.t, to: x.t, events: 1, answers: x.answer ? 1 : 0 });
  }
  for (let pass = 0; pass < 20; pass += 1) {
    const kept = runs.filter((r, i) => {
      const prev = runs[i - 1];
      const next = runs[i + 1];
      if (!prev || !next) return true;
      if (r.events === 1 && r.answers === 0) return false;
      const short = r.to - r.from < toleranceMs;
      const near = r.from - prev.to < toleranceMs || next.from - r.to < toleranceMs;
      return !(short && near);
    });
    const joined: Run[] = [];
    for (const r of kept) {
      const last = joined[joined.length - 1];
      if (last && last.key === r.key) { last.to = Math.max(last.to, r.to); last.events += r.events; last.answers += r.answers; }
      else joined.push({ ...r });
    }
    const changed = joined.length !== runs.length;
    runs = joined;
    if (!changed) break;
  }
  return runs;
}

/** How many times the work came back to a key it had left (A → B → A, or A → B → C → A), every move in between within `quickMs`. */
export function countReturns(runs: Run[], quickMs: number): number {
  let n = 0;
  for (let i = 2; i < runs.length; i += 1) {
    let j = i - 2;
    while (j >= 0 && runs[j].key !== runs[i].key) j -= 1;
    if (j < 0) continue;
    let quick = true;
    for (let k = j + 1; k <= i && quick; k += 1) quick = runs[k].from - runs[k - 1].to <= quickMs;
    if (quick) n += 1;
  }
  return n;
}

// Arabic counted nouns (فصحى): 1, 2 (dual), 3-10 (plural), 11+ (singular accusative).
type Case = 'nom' | 'gen';
function countAr(n: number, f: { one: string; two: { nom: string; gen: string }; few: string; many: string }, c: Case = 'gen'): string {
  if (n === 1) return f.one;
  if (n === 2) return f.two[c];
  if (n >= 3 && n <= 10) return `${n} ${f.few}`;
  return `${n} ${f.many}`;
}
const timesAr = (n: number) => countAr(n, { one: 'مرةً واحدة', two: { nom: 'مرتان', gen: 'مرتين' }, few: 'مرات', many: 'مرةً' });
const minutesAr = (n: number) => countAr(n, { one: 'دقيقة واحدة', two: { nom: 'دقيقتان', gen: 'دقيقتين' }, few: 'دقائق', many: 'دقيقةً' });
const devicesAr = (n: number) => countAr(n, { one: 'جهاز واحد', two: { nom: 'جهازان', gen: 'جهازين' }, few: 'أجهزة', many: 'جهازًا' });
const otherStudentsAr = (n: number) => countAr(n, { one: 'طالبٍ آخر', two: { nom: 'طالبان آخران', gen: 'طالبَين آخرَين' }, few: 'طلابٍ آخرين', many: 'طالبًا آخر' });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const minutesEn = (n: number) => plural(n, 'minute');

type DevInfo = { uas: Set<string>; framed: Set<boolean>; from: number; to: number; activity: number; answers: number; pages: Set<string> };

/** Devices that are probably one computer (the same browser family; one only ever framed in Moodle, the other never): one place. */
export function placesOf(devices: Map<string, Pick<DevInfo, 'uas' | 'framed'>>): Map<string, string> {
  const parent = new Map<string, string>([...devices.keys()].map((k) => [k, k]));
  const find = (k: string): string => { let r = k; while (parent.get(r) !== r) r = parent.get(r)!; return r; };
  const keys = [...devices.keys()].sort();
  for (let i = 0; i < keys.length; i += 1) {
    for (let j = i + 1; j < keys.length; j += 1) {
      const a = devices.get(keys[i])!;
      const b = devices.get(keys[j])!;
      const oneUa = a.uas.size === 1 && b.uas.size === 1 && [...a.uas][0] === [...b.uas][0];
      const framedApart = a.framed.size === 1 && b.framed.size === 1 && [...a.framed][0] !== [...b.framed][0];
      if (oneUa && framedApart) { const ra = find(keys[i]); const rb = find(keys[j]); if (ra !== rb) parent.set(rb < ra ? ra : rb, rb < ra ? rb : ra); }
    }
  }
  return new Map(keys.map((k) => [k, find(k)]));
}

function deviceInfo(events: DeviceEvent[], activity: Set<string>): Map<string, DevInfo> {
  const out = new Map<string, DevInfo>();
  for (const e of events) {
    const d = out.get(e.deviceHash) ?? { uas: new Set(), framed: new Set(), from: Infinity, to: -Infinity, activity: 0, answers: 0, pages: new Set() };
    if (e.ua) d.uas.add(e.ua);
    d.framed.add(e.framed === true);
    if (e.pageId) d.pages.add(e.pageId);
    if (activity.has(e.type)) {
      const t = ms(e.at);
      d.from = Math.min(d.from, t); d.to = Math.max(d.to, t); d.activity += 1;
      if (e.type === 'question_answered') d.answers += 1;
    }
    out.set(e.deviceHash, d);
  }
  return out;
}

/** two_places on one attempt's events (all its devices). */
export function twoPlaces(events: DeviceEvent[], cfg: DeviceConfig = DEVICE): DeviceFlag | null {
  const c = cfg.twoPlaces;
  const activity = new Set(cfg.activity);
  const devices = deviceInfo(events, activity);
  if (devices.size < 2) return null;
  const place = placesOf(devices);
  const placeKeys = [...new Set(place.values())];
  if (placeKeys.length < 2) return null;
  const items = events.filter((e) => activity.has(e.type)).map((e) => ({ key: place.get(e.deviceHash)!, t: ms(e.at), answer: e.type === 'question_answered' }));
  const runs = runsOf(items, c.clockToleranceSec * 1000);
  const used = [...new Set(runs.map((r) => r.key))];
  if (used.length < 2) return null;
  const returns = countReturns(runs, c.quickSwitchSec * 1000);
  const answersBy = new Map(used.map((k) => [k, runs.filter((r) => r.key === k).reduce((s, r) => s + r.answers, 0)]));
  const answeringPlaces = [...answersBy.values()].filter((n) => n >= c.minAnswersEach).length;
  const both = answeringPlaces >= 2;
  const strength = returns >= c.returns.high && both ? 'high' : returns >= c.returns.medium || (returns >= c.returns.low && both) ? 'medium' : returns >= c.returns.low ? 'low' : null;
  if (!strength) return null;

  const label = new Map(used.map((k, i) => [k, i + 1]));
  const n = used.length;
  const quickMin = Math.max(1, Math.round(c.quickSwitchSec / 60));
  const switches = runs.length - 1;
  return {
    type: 'two_places',
    strength,
    score: Math.min(1, returns / (c.returns.high * 2)),
    reason: {
      ar: `عُمل على هذه المحاولة من ${devicesAr(n)} في الوقت نفسه: عاد العمل إلى جهازٍ تركه ${timesAr(returns)}، وكلُّ انتقالٍ في أقلَّ من ${minutesAr(quickMin)}${both ? (n === 2 ? '، وأُجيب عن أسئلةٍ من كلا الجهازين' : '، وأُجيب عن أسئلةٍ من أكثر من جهاز') : ''}.`,
      en: `This attempt was worked on from ${n} devices at the same time: the work went back to a device it had left ${plural(returns, 'time')}, each move within ${minutesEn(quickMin)}${both ? (n === 2 ? ', and questions were answered on both' : ', and questions were answered on more than one') : ''}.`,
    },
    evidence: {
      returns,
      switches,
      answeredFromBoth: both,
      places: used.map((k) => {
        const members = [...place.entries()].filter(([, p]) => p === k).map(([h]) => h);
        const info = members.map((h) => devices.get(h)!);
        return {
          place: label.get(k),
          devices: members.map(deviceLabel),
          browser: [...new Set(info.flatMap((d) => [...d.uas]))],
          inMoodleFrame: [...new Set(info.flatMap((d) => [...d.framed]))],
          firstAt: iso(Math.min(...info.map((d) => d.from))),
          lastAt: iso(Math.max(...info.map((d) => d.to))),
          activity: info.reduce((s, d) => s + d.activity, 0),
          answers: answersBy.get(k) ?? 0,
          pages: info.reduce((s, d) => s + d.pages.size, 0),
        };
      }),
      timeline: runs.slice(0, 40).map((r) => ({ place: label.get(r.key), from: iso(r.from), to: iso(r.to), events: r.events, answers: r.answers })),
      ...(runs.length > 40 ? { timelineCut: runs.length - 40 } : {}),
      thresholds: { quickSwitchSec: c.quickSwitchSec, returns: c.returns, minAnswersEach: c.minAnswersEach },
    },
  };
}

export interface SameDevicePartner {
  attemptId: string; studentId: string; device: string;
  level: 'low' | 'medium' | 'high';
  returns: number; overlapSec: number; gapSec: number;
  mine: { from: string; to: string }; theirs: { from: string; to: string };
}

/**
 * same_device for one attempt: `mine` = its events, `others` = events of OTHER students' attempts at the same test on the devices
 * this attempt used, around its time (the caller fetches them by device and time).
 */
export function sameDevice(mine: DeviceEvent[], others: DeviceEvent[], cfg: DeviceConfig = DEVICE): DeviceFlag | null {
  const c = cfg.sameDevice;
  const activity = new Set(cfg.activity);
  const tol = cfg.twoPlaces.clockToleranceSec * 1000;
  const closeMs = c.closeMin * 60_000;
  const me = mine.find((e) => e.studentId)?.studentId ?? null;
  const partners: SameDevicePartner[] = [];
  const myDevices = new Set(mine.filter((e) => activity.has(e.type)).map((e) => e.deviceHash));
  for (const d of myDevices) {
    const myTimes = mine.filter((e) => e.deviceHash === d && activity.has(e.type)).map((e) => ms(e.at));
    const byAttempt = new Map<string, DeviceEvent[]>();
    for (const e of others) {
      if (e.deviceHash !== d || !activity.has(e.type) || !e.attemptId || !e.studentId || (me && e.studentId === me)) continue;
      const l = byAttempt.get(e.attemptId) ?? []; l.push(e); byAttempt.set(e.attemptId, l);
    }
    for (const [attemptId, list] of [...byAttempt.entries()].slice(0, c.maxOthers)) {
      const theirTimes = list.map((e) => ms(e.at));
      // When each student used the device (first to last activity), and how often it went back and forth between them.
      const x0 = Math.min(...myTimes); const x1 = Math.max(...myTimes);
      const y0 = Math.min(...theirTimes); const y1 = Math.max(...theirTimes);
      const shared = Math.min(x1, y1) - Math.max(x0, y0);
      const overlapMs = shared > tol ? shared : 0;
      const returns = countReturns(runsOf([...myTimes.map((t) => ({ key: 'me', t })), ...theirTimes.map((t) => ({ key: 'them', t }))], tol), closeMs);
      const gapMs = Math.max(0, y0 - x1, x0 - y1);
      const level = returns >= c.highReturns ? 'high' : overlapMs > 0 || returns >= 1 ? 'medium' : gapMs <= closeMs ? 'low' : null;
      if (!level) continue;
      partners.push({
        attemptId, studentId: list[0].studentId!, device: deviceLabel(d), level, returns,
        overlapSec: Math.round(overlapMs / 1000), gapSec: Math.round(gapMs / 1000),
        mine: { from: iso(x0), to: iso(x1) }, theirs: { from: iso(y0), to: iso(y1) },
      });
    }
  }
  if (!partners.length) return null;
  const rank = { low: 1, medium: 2, high: 3 } as const;
  partners.sort((a, b) => rank[b.level] - rank[a.level] || a.gapSec - b.gapSec || (a.attemptId < b.attemptId ? -1 : 1));
  const top = partners[0];
  const students = new Set(partners.map((p) => p.studentId)).size;
  const whoseAr = students === 1 ? `محاولة ${otherStudentsAr(1)}` : `محاولات ${otherStudentsAr(students)}`;
  const whose = students === 1 ? "another student's attempt" : `${students} other students' attempts`;
  const reason = top.level === 'high'
    ? {
      ar: `استُخدم الجهاز نفسه في هذه المحاولة وفي ${whoseAr} في الاختبار نفسه، مع التنقّل بين المحاولتين ${timesAr(top.returns)} (ويتطلّب ذلك تسجيل الدخول من جديد في كل مرة).`,
      en: `The same device was used for this attempt and for ${whose} at the same test, going back and forth between the attempts ${plural(top.returns, 'time')} (each time needs signing in again).`,
    }
    : top.level === 'medium'
      ? {
        ar: `استُخدم الجهاز نفسه في هذه المحاولة وفي ${whoseAr} في الاختبار نفسه في الوقت ذاته.`,
        en: `The same device was used for this attempt and for ${whose} at the same test at the same time.`,
      }
      : (() => {
        const m = Math.round(top.gapSec / 60);
        return {
          ar: `استُخدم الجهاز نفسه في ${whoseAr} في الاختبار نفسه ${m < 1 ? 'بفارق أقلَّ من دقيقة' : `بفارق ${minutesAr(m)}`} قبل هذه المحاولة أو بعدها.`,
          en: `The same device was used for ${whose} at the same test ${m < 1 ? 'less than a minute' : minutesEn(m)} before or after this attempt.`,
        };
      })();
  return {
    type: 'same_device',
    strength: top.level,
    score: top.level === 'high' ? 0.9 : top.level === 'medium' ? 0.6 : 0.3,
    reason,
    evidence: {
      partners: partners.slice(0, 20),
      ...(partners.length > 20 ? { partnersCut: partners.length - 20 } : {}),
      otherStudents: students,
      thresholds: { closeMin: c.closeMin, highReturns: c.highReturns },
    },
  };
}

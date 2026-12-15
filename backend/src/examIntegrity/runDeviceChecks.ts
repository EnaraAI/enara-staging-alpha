import { AssessmentAttempt } from '../models/AssessmentAttempt';
import { logger, serializeError } from '../utils/logging';
import { DEVICE, DEVICE_FLAG, DEVICE_SOURCE, DEVICE_VERSION } from './device.config';
import { sameDevice, twoPlaces, type DeviceEvent, type DeviceFlag } from './deviceChecks';
import { raiseFlag } from './flagStore';
import { ExamIntegrityEvent } from './models';
import { classOfAttempt } from './scope';
import { examIntegrityOn, examIntegrityOnAnywhere } from './switch';

// Exam integrity, anti-cheating track C step 6: gathers one submitted attempt's device facts and raises two_places / same_device
// (deviceChecks.ts; numbers in device.config.ts) with source 'device'. Runs when an attempt is submitted, again when the page's
// last batch of events arrives, and in the daily sweep. Re-running is safe: one flag per (attempt, type, source), updated in
// place; a review is never reset; a check that no longer finds anything leaves an existing flag as it is. When same_device finds
// other attempts, each of them is checked again too, so both students' flags name each other. Nothing here changes a grade or
// tells the student anything.

/** Site switch LMS_EXAM_DEVICE_FLAGS_ENABLED (and the school must have exam integrity on). */
export function deviceFlagsOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env[DEVICE_FLAG] ?? '').trim().toLowerCase() === 'true';
}

const FIELDS = 'type at deviceHash pageId ua framed attemptId studentId';
const SERVER_DEVICE = 'server';
/** Other students' events read for one attempt, at most (a shared school computer over a busy morning). */
const MAX_OTHER_EVENTS = 5000;

type AttemptDoc = {
  id: string; studentId: string; institutionId?: string | null; assessmentId: string; assessmentTitle?: string; assignmentId?: string | null;
  subject?: string; status: string; startedAt?: Date; submittedAt?: Date;
};

export interface DeviceRun { ran: boolean; skipped?: string; raised: { type: string; strength: string }[]; partners: string[] }

export async function runDeviceChecks(attemptId: string, opts: { cascade?: boolean } = {}): Promise<DeviceRun> {
  const a = await AssessmentAttempt.findOne({ id: attemptId })
    .select('id studentId institutionId assessmentId assessmentTitle assignmentId subject status startedAt submittedAt')
    .lean() as AttemptDoc | null;
  if (!a) return { ran: false, skipped: 'no_attempt', raised: [], partners: [] };
  if (!a.institutionId || !examIntegrityOn(a.institutionId) || !deviceFlagsOn()) return { ran: false, skipped: 'switch_off', raised: [], partners: [] };
  if (a.status !== 'submitted') return { ran: false, skipped: 'not_submitted', raised: [], partners: [] };

  // The server's own events (deviceHash 'server': an in-platform lock close, services/platformLock.ts) are no device.
  const mine = await ExamIntegrityEvent.find({ attemptId: a.id, deviceHash: { $ne: SERVER_DEVICE } }).select(FIELDS).lean() as unknown as DeviceEvent[];
  if (!mine.length) return { ran: false, skipped: 'no_events', raised: [], partners: [] };

  const activity = new Set(DEVICE.activity);
  const active = mine.filter((e) => activity.has(e.type));
  const devices = [...new Set(active.map((e) => e.deviceHash))];
  let others: DeviceEvent[] = [];
  if (devices.length) {
    const times = active.map((e) => new Date(e.at).getTime());
    const close = DEVICE.sameDevice.closeMin * 60_000;
    others = await ExamIntegrityEvent.find({
      institutionId: a.institutionId,
      deviceHash: { $in: devices.filter((d) => d !== SERVER_DEVICE) },
      at: { $gte: new Date(Math.min(...times) - close), $lte: new Date(Math.max(...times) + close) },
      studentId: { $ne: a.studentId },
      // The same test: the same class assignment, or (self-paced) the same assessment taken on its own.
      ...(a.assignmentId ? { assignmentId: a.assignmentId } : { assessmentId: a.assessmentId, kind: 'assessment' }),
      type: { $in: DEVICE.activity },
    }).sort({ at: 1 }).limit(MAX_OTHER_EVENTS).select(FIELDS).lean() as unknown as DeviceEvent[];
  }

  const flags = [twoPlaces(mine), sameDevice(mine, others)].filter((f): f is DeviceFlag => !!f);
  const partners = [...new Set(flags.filter((f) => f.type === 'same_device').flatMap((f) => (f.evidence.partners as { attemptId: string }[]).map((p) => p.attemptId)))];
  const raised: DeviceRun['raised'] = [];
  if (flags.length) {
    const classId = await classOfAttempt(a);
    for (const f of flags) {
      await raiseFlag({
        institutionId: a.institutionId, studentId: a.studentId, attemptId: a.id, assessmentId: a.assessmentId, assignmentId: a.assignmentId ?? null, classId,
        subject: a.subject ?? null, assessmentTitle: a.assessmentTitle ?? null, type: f.type, source: DEVICE_SOURCE, strength: f.strength, score: f.score,
        reason: f.reason, evidence: f.evidence, detectorVersion: DEVICE_VERSION,
      });
      raised.push({ type: f.type, strength: f.strength });
    }
  }
  // The other students' attempts: checked again so their flag names this attempt too (one level only).
  if (opts.cascade !== false) {
    for (const p of partners) {
      try { await runDeviceChecks(p, { cascade: false }); } catch (error) { logger.warn('exam_device_checks_failed', { attemptId: p, error: serializeError(error) }); }
    }
  }
  return { ran: true, raised, partners };
}

/** Fire and forget from the submit and events paths: never delays or fails them. Nothing at all while a switch is off. */
export function scheduleDeviceChecks(attemptId: string, institutionId: string | null | undefined): void {
  if (!institutionId || !examIntegrityOn(institutionId) || !deviceFlagsOn()) return;
  void runDeviceChecks(attemptId).catch((error) => logger.warn('exam_device_checks_failed', { attemptId, error: serializeError(error) }));
}

/** Daily: re-check the submitted attempts of the last days in schools with exam integrity on. */
export async function sweepDeviceChecks(opts: { now?: Date; limit?: number; budgetMs?: number; schools?: string[] } = {}): Promise<{ checked: number; raised: number; failed: number; stoppedEarly?: boolean }> {
  if (!examIntegrityOnAnywhere() || !deviceFlagsOn()) return { checked: 0, raised: 0, failed: 0 };
  const schools = opts.schools ?? String(process.env.LMS_EXAM_INTEGRITY_SCHOOLS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const started = Date.now();
  const since = new Date((opts.now ?? new Date()).getTime() - DEVICE.sweep.days * 86_400_000);
  const rows = await AssessmentAttempt.find({ institutionId: { $in: schools }, status: 'submitted', submittedAt: { $gte: since } })
    .sort({ submittedAt: -1 }).limit(opts.limit ?? DEVICE.sweep.limit).select('id').lean();
  let raised = 0; let failed = 0; let checked = 0;
  for (const r of rows) {
    if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) return { checked, raised, failed, stoppedEarly: true };
    checked += 1;
    // No cascade: every attempt of the window is checked on its own anyway.
    try { raised += (await runDeviceChecks(r.id, { cascade: false })).raised.length; } catch (error) { failed += 1; logger.warn('exam_device_checks_failed', { attemptId: r.id, error: serializeError(error) }); }
  }
  return { checked, raised, failed };
}

// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md; switch LMS_ACCESSIBILITY_ENABLED, per-student setting enaraVoice):
// Read aloud in ENARA's own tutor voice. The browser sends one sentence at a time (it highlights the sentence being read); the
// server answers with that sentence's MP3:
//   1. from the cache (a11y_speech_cache), when any student had the same sentence read before: no cost;
//   2. otherwise from our voice service (services/ourVoice.ts, VoxCPM2 on Modal, engine switch ourVoice), metered there as
//      'enara_voice' audio seconds, then cached. The ElevenLabs fallback of the live call is NOT used here (it costs per character
//      and the browser has its own fallback): when our voice can't speak now, the answer is 503 and the browser reads that sentence
//      with the device's voice.
// Cost guard: at most DAILY_NEW_CHARS new (not cached) characters per student per day (cached sentences are free and not counted).
import { createHash } from 'crypto';
import { A11ySpeech, A11ySpeechUsage } from '../models/A11ySpeech';
import { AppError } from '../middleware/errorHandler';
import { logger, serializeError } from '../utils/logging';
import { ourVoiceOn, synthesizeOurVoice, warmOurVoiceForPage } from './ourVoice';
import { speakFushaNumbers } from './fushaNumbers';

export const SPEECH_MAX_CHARS = 400;
export const DAILY_NEW_CHARS = 20_000;
/** MP3 at 32 kbps is 4 KB a second; the voice's own length guard stops at 60 s. */
const MAX_AUDIO_BYTES = 61 * 4000;
const VOICE_VERSION = 'a11y-v1|voxcpm2|m';

export type SpeechLang = 'ar' | 'en';

/** The text as it is spoken: no markup or tags, one line, digits as fusha words in Arabic. '' when nothing is left. */
export function speechText(raw: unknown, lang: SpeechLang): string {
  if (typeof raw !== 'string') return '';
  let t = raw.replace(/<[^>]+>/g, ' ').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/https?:\/\/\S+/g, ' ').replace(/[*_`#>|~]/g, ' ').replace(/\s+/g, ' ').trim();
  if (lang === 'ar') t = speakFushaNumbers(t).replace(/\s+/g, ' ').trim();
  return t;
}

export const speechLang = (raw: unknown, text: string): SpeechLang =>
  raw === 'ar' || raw === 'en' ? raw : /[\u0600-\u06FF]/.test(text) ? 'ar' : 'en';

/** One cache entry per (voice version, language, spoken text). */
export const speechKey = (text: string, lang: SpeechLang): string => createHash('sha256').update(`${VOICE_VERSION}|${lang}|${text}`).digest('hex');

export const usageDay = (now = new Date()): string => now.toISOString().slice(0, 10);

async function collect(stream: ReadableStream<Uint8Array>, max: number): Promise<Buffer> {
  const reader = stream.getReader();
  const parts: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value?.byteLength) continue;
    const room = max - size;
    parts.push(Buffer.from(value.subarray(0, Math.max(0, Math.min(room, value.byteLength)))));
    size += Math.min(room, value.byteLength);
    if (size >= max) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return Buffer.concat(parts);
}

export interface SpeechDeps {
  voiceOn: () => boolean;
  synth: typeof synthesizeOurVoice;
}
const realDeps: SpeechDeps = { voiceOn: ourVoiceOn, synth: synthesizeOurVoice };

/** Takes `chars` from the student's daily allowance; false when it would go over. */
async function takeAllowance(studentId: string, chars: number, day: string): Promise<boolean> {
  try {
    const row = await A11ySpeechUsage.findOneAndUpdate(
      { studentId, day, chars: { $lte: DAILY_NEW_CHARS - chars } },
      { $inc: { chars } },
      { upsert: true, new: true },
    ).lean();
    return Boolean(row);
  } catch (error) {
    // The day's row exists and is over the cap: the upsert's insert collides with it.
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
}

async function giveBack(studentId: string, chars: number, day: string): Promise<void> {
  await A11ySpeechUsage.updateOne({ studentId, day }, { $inc: { chars: -chars } }).catch(() => undefined);
}

export interface SpeechResult { audio: Buffer; mime: string; cached: boolean }

/** One sentence in ENARA's voice for a student: from the cache, or made now (and cached). Throws AppError 400/429/503. */
export async function speakForStudent(params: { studentId: string; text: unknown; lang?: unknown }, deps: SpeechDeps = realDeps, now = new Date()): Promise<SpeechResult> {
  const lang0 = speechLang(params.lang, typeof params.text === 'string' ? params.text : '');
  const text = speechText(params.text, lang0);
  if (!text || text.length > SPEECH_MAX_CHARS) throw new AppError(`Text must be 1-${SPEECH_MAX_CHARS} characters`, 400, 'VALIDATION_ERROR');
  const key = speechKey(text, lang0);
  const hit = await A11ySpeech.findOneAndUpdate({ key }, { $inc: { hits: 1 }, $set: { lastUsedAt: now } }, { projection: { data: 1, mime: 1 } }).lean();
  if (hit?.data) {
    const d = hit.data as unknown as Buffer | { buffer: Buffer };
    return { audio: Buffer.isBuffer(d) ? d : Buffer.from(d.buffer), mime: hit.mime, cached: true };
  }
  if (!deps.voiceOn()) throw new AppError("ENARA's voice is not available now", 503, 'VOICE_UNAVAILABLE');
  const day = usageDay(now);
  if (!(await takeAllowance(params.studentId, text.length, day))) {
    throw new AppError("Today's read-aloud allowance is used up; the device voice reads instead", 429, 'VOICE_DAILY_LIMIT');
  }
  let audio: Buffer;
  try {
    const stream = await deps.synth(text, { language: lang0 === 'ar' ? 'arabic' : 'english', format: 'mp3_22050_32', sessionId: `a11y-read-${params.studentId}` });
    audio = await collect(stream, MAX_AUDIO_BYTES);
    if (!audio.byteLength) throw new Error('empty audio');
  } catch (error) {
    await giveBack(params.studentId, text.length, day);
    logger.warn('a11y_voice_failed', { error: serializeError(error) });
    throw new AppError("ENARA's voice is not available now", 503, 'VOICE_UNAVAILABLE');
  }
  await A11ySpeech.updateOne(
    { key },
    { $setOnInsert: { key, lang: lang0, chars: text.length, mime: 'audio/mpeg', data: audio, bytes: audio.byteLength, hits: 1, lastUsedAt: now } },
    { upsert: true },
  ).catch((error) => logger.warn('a11y_voice_cache_write_failed', { error: serializeError(error) }));
  return { audio, mime: 'audio/mpeg', cached: false };
}

/** A lesson page opened by a student with ENARA's voice on: wake the voice's container (at most once a minute per server). */
export function warmA11yVoice(): boolean {
  return warmOurVoiceForPage();
}

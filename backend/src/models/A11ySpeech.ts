import { Schema, model, models, type Model } from 'mongoose';

// Accessibility week 2 (docs/accessibility/WEEK2_NOTES.md): Read aloud in ENARA's voice.
//   a11y_speech_cache: one sentence's audio (MP3, 22 kHz, 32 kbps: about 4 KB a second) per (voice version, language, text), so the
//                      same lesson sentence is made once and replayed for every student after it (never paid for twice).
//   a11y_speech_usage: new (not cached) characters per student per day, against a daily cap (cost guard).
// Both collections appear on the first write: no migration. Rollback: switch off; the rows can stay (or be dropped: only a cache).

export interface IA11ySpeech { key: string; lang: 'ar' | 'en'; chars: number; mime: string; data: Buffer; bytes: number; createdAt?: Date; lastUsedAt?: Date; hits: number }
const speechSchema = new Schema<IA11ySpeech>(
  {
    key: { type: String, required: true, unique: true },
    lang: { type: String, enum: ['ar', 'en'], required: true },
    chars: { type: Number, required: true },
    mime: { type: String, required: true },
    data: { type: Buffer, required: true },
    bytes: { type: Number, required: true },
    lastUsedAt: { type: Date },
    hits: { type: Number, default: 0 },
  },
  { collection: 'a11y_speech_cache', timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
export const A11ySpeech = (models.A11ySpeech as Model<IA11ySpeech>) || model<IA11ySpeech>('A11ySpeech', speechSchema);

export interface IA11ySpeechUsage { studentId: string; day: string; chars: number }
const usageSchema = new Schema<IA11ySpeechUsage>(
  { studentId: { type: String, required: true }, day: { type: String, required: true }, chars: { type: Number, default: 0 } },
  { collection: 'a11y_speech_usage', versionKey: false },
);
usageSchema.index({ studentId: 1, day: 1 }, { unique: true });
export const A11ySpeechUsage = (models.A11ySpeechUsage as Model<IA11ySpeechUsage>) || model<IA11ySpeechUsage>('A11ySpeechUsage', usageSchema);

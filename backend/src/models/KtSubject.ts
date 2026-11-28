import { Schema, model, models, type Model } from 'mongoose';
import { GUESS_RULES, type ItemFormatDef } from '../services/kt/params';

// Knowledge tracing (plan §1b, §1c): subjects and item formats are configuration data. The engine reads ids only.

export interface IKtSubject {
  id: string;
  /** null: available to every school. A school may add its own subjects later. */
  institutionId?: string | null;
  name: { en: string; ar?: string };
  levelRange?: { from?: string; to?: string };
  frameworks: string[];
  /** Stored now, used in Phase 2 (conversation extractors). */
  extractorId: string;
  /** Default language of instruction; schools override per class and subject (owner, 29 Nov 2026). */
  languageOfInstruction: 'en' | 'ar' | 'bilingual';
  createdAt?: Date;
  updatedAt?: Date;
}

const subjectSchema = new Schema<IKtSubject>(
  {
    id: { type: String, required: true, unique: true, match: /^[a-z0-9][a-z0-9_.-]{0,63}$/ },
    institutionId: { type: String, default: null },
    name: { en: { type: String, required: true }, ar: String },
    levelRange: { from: String, to: String },
    frameworks: { type: [String], default: [] },
    extractorId: { type: String, required: true },
    languageOfInstruction: { type: String, enum: ['en', 'ar', 'bilingual'], default: 'en' },
  },
  { collection: 'kt_subjects', timestamps: true, versionKey: false },
);

export const KtSubject = (models.KtSubject as Model<IKtSubject>) || model<IKtSubject>('KtSubject', subjectSchema);

export type IItemFormat = ItemFormatDef & { createdAt?: Date; updatedAt?: Date };

const formatSchema = new Schema<IItemFormat>(
  {
    id: { type: String, required: true, unique: true, match: /^[a-z0-9_]{1,40}$/ },
    name: { type: String, required: true },
    defaultGuess: { type: Number, required: true, min: 0, max: 0.5 },
    guessRule: { type: String, enum: GUESS_RULES, required: true },
  },
  { collection: 'item_formats', timestamps: true, versionKey: false },
);

export const ItemFormat = (models.ItemFormat as Model<IItemFormat>) || model<IItemFormat>('ItemFormat', formatSchema);

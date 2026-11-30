import { Schema, model, type Document } from 'mongoose';

// Saudi pack collections (docs/saudi/SAUDI_PACK.md).
//
// sa_imports (PR 1): one row per confirmed Noor / Madrasati import: the file's column layout (to export it back the same way) and,
// per data row, the matched learner and the values imported. Never a national id (the column is recorded as a column only, its
// values are dropped), never the name of a row that matched no learner (only the row number and why).
export interface ISaImportRow { row: number; studentId?: string; matchedBy?: 'school_number' | 'name_class' | 'name'; status: 'imported' | 'unchanged' | 'unmatched' | 'skipped'; reason?: string; values?: Record<string, number | string> }
export interface ISaImport extends Document {
  id: string;
  institutionId: string;
  source: 'noor' | 'madrasati';
  subject: string;
  semester: string;
  fileName: string;
  sheet: string;
  /** The header row(s) as they were in the file (one array per header row). */
  headerRows: string[][];
  /** Each column of the file and the field it was mapped to ('' = not imported). */
  columns: { index: number; header: string; field: string }[];
  rows: ISaImportRow[];
  counts: { rows: number; matched: number; unmatched: number; ledgerEntries: number; unchanged: number };
  createdBy: string;
  createdAt?: Date;
}

const rowSchema = new Schema<ISaImportRow>({
  row: { type: Number, required: true }, studentId: String, matchedBy: { type: String, enum: ['school_number', 'name_class', 'name'] },
  status: { type: String, enum: ['imported', 'unchanged', 'unmatched', 'skipped'], required: true }, reason: { type: String, maxlength: 120 }, values: { type: Schema.Types.Mixed },
}, { _id: false });

const importSchema = new Schema<ISaImport>({
  id: { type: String, required: true, unique: true },
  institutionId: { type: String, required: true },
  source: { type: String, enum: ['noor', 'madrasati'], required: true },
  subject: { type: String, required: true, maxlength: 80 },
  semester: { type: String, required: true, maxlength: 40 },
  fileName: { type: String, maxlength: 200 },
  sheet: { type: String, maxlength: 100 },
  headerRows: { type: [[String]], default: [] },
  columns: { type: [new Schema({ index: Number, header: { type: String, maxlength: 200 }, field: { type: String, maxlength: 60 } }, { _id: false })], default: [] },
  rows: { type: [rowSchema], default: [] },
  counts: { type: new Schema({ rows: Number, matched: Number, unmatched: Number, ledgerEntries: Number, unchanged: Number }, { _id: false }), default: undefined },
  createdBy: { type: String, required: true },
}, { collection: 'sa_imports', timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
importSchema.index({ institutionId: 1, createdAt: -1 });

export const SaImport = model<ISaImport>('SaImport', importSchema);

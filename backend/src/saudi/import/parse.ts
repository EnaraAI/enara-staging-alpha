import readXlsxFile from 'read-excel-file/node';
import { AppError } from '../../middleware/errorHandler';
import { parseCsv } from '../../parents/csvInvites';
import type { Cell } from './headers';

// Reads an uploaded .xlsx or .csv into sheets of rows (Saudi pack PR 1). Parser: read-excel-file (MIT; checked 30 Nov 2026: no npm
// advisories for it or its dependencies). The file stays in memory for the request only; it is never written anywhere.
export const MAX_FILE_BYTES = 700_000; // the API's JSON body limit is 1 MB and the file comes base64-encoded
export const MAX_ROWS = 3000;
export interface Sheet { name: string; rows: Cell[][] }

const bad = (m: string) => new AppError(m, 400, 'VALIDATION_ERROR');

export function fileBytes(base64: unknown): Buffer {
  if (typeof base64 !== 'string' || !base64.length) throw bad('اختر ملفاً لرفعه');
  const clean = base64.replace(/^data:[^,]*,/, '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(clean)) throw bad('الملف غير صالح');
  const buf = Buffer.from(clean, 'base64');
  if (!buf.length) throw bad('الملف فارغ');
  if (buf.length > MAX_FILE_BYTES) throw bad('حجم الملف أكبر من 700 كيلوبايت؛ قسّمه إلى ملفات أصغر');
  return buf;
}

/** The kind of file from its first bytes (an .xlsx is a zip), whatever its name says. */
export function kindOf(buf: Buffer, fileName = ''): 'xlsx' | 'csv' {
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'xlsx';
  if (/\.xls$/i.test(fileName) || (buf[0] === 0xd0 && buf[1] === 0xcf)) throw bad('صيغة Excel القديمة (.xls) غير مدعومة؛ احفظ الملف بصيغة .xlsx أو .csv');
  return 'csv';
}

export async function readSheets(buf: Buffer, fileName = ''): Promise<Sheet[]> {
  if (kindOf(buf, fileName) === 'csv') {
    let t = buf.toString('utf8').replace(/^﻿/, '');
    // Excel in Arabic locales often saves CSV with semicolons: use them when the first line has more of them than commas.
    const first = t.split(/\r?\n/, 1)[0] ?? '';
    if ((first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0)) t = t.split('\n').map((l) => l.replace(/;/g, ',')).join('\n');
    return [{ name: 'CSV', rows: cap(parseCsv(t)) }];
  }
  try {
    const sheets = await readXlsxFile(buf);
    return sheets.map((s: { sheet: string; data: Cell[][] }) => ({ name: String(s.sheet), rows: cap(s.data) }));
  } catch {
    throw bad('تعذّرت قراءة ملف Excel؛ تأكد أنه ملف .xlsx سليم');
  }
}

function cap(rows: Cell[][]): Cell[][] {
  if (rows.length > MAX_ROWS) throw bad(`الملف فيه أكثر من ${MAX_ROWS} صف؛ قسّمه إلى ملفات أصغر`);
  return rows.map((r) => r.slice(0, 60));
}

// CSV import of staff accounts (People page): reads the file in the browser
// into rows of name, email and role, and writes the sign-in details file the
// admin downloads afterwards. The server checks every row again.

export const STAFF_CSV_MAX_ROWS = 50;
export const STAFF_CSV_TEMPLATE = 'name,email,role\nSara Ali,sara@school.edu,Teacher\nOmar Hassan,omar@school.edu,Academic Manager\n';

export type StaffCsvRow = { line: number; name: string; email: string; role: string };
export type StaffCsvResult = { rows: StaffCsvRow[]; problem?: string };

/** Splits CSV text into records: quoted fields, "" inside quotes, CRLF or LF, comma or semicolon. */
export function csvRecords(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); out.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); out.push(row); }
  return out;
}

const HEADERS: Record<'name' | 'email' | 'role', string[]> = {
  name: ['name', 'full name', 'الاسم', 'اسم'],
  email: ['email', 'e-mail', 'email address', 'البريد', 'البريد الإلكتروني', 'الإيميل', 'الايميل'],
  role: ['role', 'job', 'position', 'الدور', 'الوظيفة'],
};

/** Reads the file's text. Needs a header row with at least email and role columns. */
export function parseStaffCsv(text: string): StaffCsvResult {
  const records = csvRecords(text);
  const headerAt = records.findIndex((r) => r.some((c) => c.trim()));
  if (headerAt < 0) return { rows: [], problem: 'The file is empty.' };
  const header = records[headerAt].map((c) => c.trim().toLowerCase());
  const col = (k: keyof typeof HEADERS) => header.findIndex((h) => HEADERS[k].includes(h));
  const at = { name: col('name'), email: col('email'), role: col('role') };
  if (at.email < 0 || at.role < 0) return { rows: [], problem: 'The first row must name the columns: name, email, role.' };
  const rows: StaffCsvRow[] = [];
  records.forEach((r, i) => {
    if (i <= headerAt || !r.some((c) => c.trim())) return;
    const cell = (j: number) => (j >= 0 ? (r[j] ?? '').trim() : '');
    rows.push({ line: i + 1, name: cell(at.name), email: cell(at.email), role: cell(at.role) });
  });
  if (!rows.length) return { rows, problem: 'The file has no people in it, only the header row.' };
  if (rows.length > STAFF_CSV_MAX_ROWS) return { rows, problem: `The file has ${rows.length} people. Up to ${STAFF_CSV_MAX_ROWS} per file: split it and upload the rest after.` };
  return { rows };
}

const csvCell = (v: string) => {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The sign-in details file: one row per created account. */
export function credentialsCsv(created: { name: string; email: string; role: string; password: string }[], website: string): string {
  const role = (r: string) => (r === 'academic_manager' ? 'Academic Manager' : r === 'teacher' ? 'Teacher' : r);
  const lines = [['name', 'email', 'role', 'temporary password', 'website'], ...created.map((c) => [c.name, c.email, role(c.role), c.password, website])];
  return '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

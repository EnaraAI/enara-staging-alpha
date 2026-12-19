// Marking bot: the class list and matching a paper to a student. The teacher sends the list once (one name or number per line); each
// student gets a number (1..n) that stays theirs, so one student's papers in several exams never mix.
import type { Student } from './types';

export const MAX_STUDENTS = 80;

/** Arabic-aware normalisation for matching names: no diacritics or tatweel, one alef, ya/alef maqsura and ta marbuta/ha unified. */
export function normName(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const toAsciiDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

/** One student per non-empty line; a leading "1-", "1.", "1)" or "١-" is the teacher's own numbering and is dropped. */
export function parseRoster(text: string): Student[] {
  const names: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = toAsciiDigits(raw).replace(/^\s*\d{1,3}\s*[-.)،,:]\s*/, '').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    names.push(line.slice(0, 80));
    if (names.length >= MAX_STUDENTS) break;
  }
  return names.map((name, i) => ({ no: i + 1, name }));
}

/** What a paper says about its student: a number ("رقم 5", "No. 5", "5") or a name. */
export interface PaperId { no?: number; name?: string }

export function matchStudent(id: PaperId, students: Student[]): { student?: Student; candidates: number[] } {
  if (id.no !== undefined) {
    const s = students.find((x) => x.no === id.no);
    return s ? { student: s, candidates: [s.no] } : { candidates: [] };
  }
  const want = normName(id.name ?? '');
  if (!want) return { candidates: [] };
  const exact = students.filter((s) => normName(s.name) === want);
  if (exact.length === 1) return { student: exact[0], candidates: [exact[0].no] };
  if (exact.length > 1) return { candidates: exact.map((s) => s.no) };
  const wantTokens = want.split(' ');
  // Every word the paper gives is in the student's name ("أحمد علي" for "أحمد علي حسن"), or the other way round.
  const partial = students.filter((s) => {
    const have = normName(s.name).split(' ');
    return wantTokens.every((t) => have.includes(t)) || (have.length >= 2 && have.every((t) => wantTokens.includes(t)));
  });
  if (partial.length === 1) return { student: partial[0], candidates: [partial[0].no] };
  return { candidates: partial.map((s) => s.no) };
}

/** A typed answer to "which student?": a number in the list, or a name that matches exactly one student. */
export function pickFromReply(text: string, students: Student[]): Student | undefined {
  const t = toAsciiDigits(text).trim();
  if (/^\d{1,3}$/.test(t)) return students.find((s) => s.no === Number(t));
  return matchStudent({ name: t }, students).student;
}

export { toAsciiDigits };

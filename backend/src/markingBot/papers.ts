// Marking bot: turning what the teacher sent into papers. One message or one file is one student's paper; a file may hold several
// papers separated by a line of dashes or equals signs (----- or =====). Each paper may start with the student's name or number
// ("الاسم: ...", "رقم 5", "Name: ..."); a single-paper file may also be named after the student ("5.pdf", "أحمد علي.docx").
import path from 'path';
import { toAsciiDigits, type PaperId } from './roster';

export const MAX_PAPERS_PER_MESSAGE = 10;
export const MIN_WORDS_WITHOUT_NAME = 5;

const SEPARATOR = /^\s*(?:-{4,}|={4,}|_{4,})\s*$/m;
const NAME_LINE = /^\s*(?:اسم الطالب|الاسم|اسم الطالبة|اسم|student name|name)\s*[:：\-–]\s*(.+?)\s*$/i;
const NO_LINE = /^\s*(?:رقم الطالب|رقم الطالبة|الرقم|رقم|student no\.?|no\.?|number|#)\s*[:：\-–]?\s*(\d{1,3})\s*$/i;

export interface Paper { id: PaperId; hint: string; body: string }

export const wordCount = (s: string): number => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** The student id a header line gives, if any. */
export function headerId(line: string): PaperId | null {
  const l = toAsciiDigits(line);
  const n = NO_LINE.exec(l);
  if (n) return { no: Number(n[1]) };
  const m = NAME_LINE.exec(l);
  if (m) {
    const v = m[1].trim();
    return /^\d{1,3}$/.test(v) ? { no: Number(v) } : { name: v };
  }
  return null;
}

/** The student id a file name gives ("5.pdf", "رقم 5.docx", "أحمد علي.pdf"); generic names (scan, paper, IMG_...) give none. */
export function fileNameId(fileName: string): PaperId | null {
  const base = toAsciiDigits(path.basename(fileName, path.extname(fileName))).replace(/[_]+/g, ' ').trim();
  if (!base) return null;
  if (/^\d{1,3}$/.test(base)) return { no: Number(base) };
  const h = headerId(base.replace(/^(رقم|no)\s*/i, (m) => `${m}: `));
  if (h) return h;
  if (/\d{3,}|^(img|scan|doc|document|paper|file|ورقة|امتحان|exam)\b/i.test(base)) return null;
  return /\p{L}/u.test(base) && base.split(' ').length <= 5 ? { name: base } : null;
}

/** Splits a message or a file's text into papers and reads each one's student. */
export function splitPapers(text: string, opts: { caption?: string; fileName?: string } = {}): Paper[] {
  const chunks = text.split(SEPARATOR).map((c) => c.trim()).filter(Boolean).slice(0, MAX_PAPERS_PER_MESSAGE);
  const papers: Paper[] = chunks.map((chunk) => {
    const lines = chunk.split(/\r?\n/);
    for (let i = 0; i < Math.min(3, lines.length); i++) {
      const id = headerId(lines[i]);
      if (id) {
        const body = [...lines.slice(0, i), ...lines.slice(i + 1)].join('\n').trim();
        return { id, hint: lines[i].trim().slice(0, 60), body };
      }
    }
    return { id: {}, hint: '', body: chunk };
  });
  // One paper with no name inside: the caption, then the file name, may say whose it is.
  if (papers.length === 1 && papers[0].id.no === undefined && papers[0].id.name === undefined) {
    const fromCaption = opts.caption ? headerId(opts.caption) ?? (opts.caption.trim().split(/\s+/).length <= 5 ? { name: opts.caption.trim() } : null) : null;
    const fromFile = opts.fileName ? fileNameId(opts.fileName) : null;
    const id = fromCaption ?? fromFile;
    if (id) papers[0] = { ...papers[0], id, hint: (opts.caption?.trim() || opts.fileName || '').slice(0, 60) };
  }
  return papers;
}

// Quick marking (owner, 19 Dec 2026): no class and no exam. A paper carries its own question at the top ("السؤال: ..."), then the
// answer (after "الإجابة: ..." or a blank line). The student's name is optional ("الاسم: ..."). A message with a question and no answer
// sets the question for the papers that follow.
const QUESTION_LINE = /^\s*(?:السؤال|سؤال|نص السؤال|question|q)\s*[:：\-–]\s*(.*)$/i;
const ANSWER_LINE = /^\s*(?:الإجابة|الاجابة|إجابة الطالب|اجابة الطالب|الجواب|answer|a)\s*[:：\-–]\s*(.*)$/i;

export interface QuickPaper { question?: string; answer: string; name?: string }

export function parseQuick(chunk: string): QuickPaper {
  const lines = chunk.split(/\r?\n/);
  let name: string | undefined;
  let question: string | undefined;
  let after: string[] = []; // lines after the question line: the answer, unless an answer line comes later (then they are the question's)
  let answer: string[] | null = null;
  for (const line of lines) {
    if (answer) { answer.push(line); continue; }
    if (question === undefined) {
      const id = headerId(line);
      if (id) { if (id.name && name === undefined) name = id.name.slice(0, 60); continue; }
      const q = QUESTION_LINE.exec(line);
      if (q) { question = q[1].trim(); continue; }
    }
    const a = ANSWER_LINE.exec(line);
    if (a) {
      if (question !== undefined) question = [question, ...after.map((l) => l.trim())].filter(Boolean).join(' ');
      else if (after.length) after = after.filter((l) => l.trim());
      answer = a[1].trim() ? [a[1]] : [];
      if (question === undefined && after.length) answer.unshift(...after);
      after = [];
      continue;
    }
    after.push(line);
  }
  const body = (answer ?? after).join('\n').trim();
  return { ...(question ? { question: question.slice(0, 2000) } : {}), answer: body, ...(name ? { name } : {}) };
}

/** A quick paper's type and language: an English answer if it is mostly Latin letters; an essay when the answer is long. */
export function quickKind(answer: string): { kind: 'essay' | 'short_answer'; lang: 'ar' | 'en' } {
  const ar = (answer.match(/[\u0600-\u06FF]/g) ?? []).length;
  const en = (answer.match(/[A-Za-z]/g) ?? []).length;
  return { kind: wordCount(answer) > 60 ? 'essay' : 'short_answer', lang: en > ar ? 'en' : 'ar' };
}

export function splitChunks(text: string): string[] {
  return text.split(SEPARATOR).map((c) => c.trim()).filter(Boolean).slice(0, MAX_PAPERS_PER_MESSAGE);
}

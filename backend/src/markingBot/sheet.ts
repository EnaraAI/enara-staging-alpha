// Marking bot: one exam's marks as an Excel sheet (right to left): every student in the class list, in list order, with each
// criterion, the total and whether the paper needs the teacher's look. Students with no paper yet show "لم تُسلَّم".
import writeXlsxFile from 'write-excel-file/node';
import type { ClassRec, ExamRec, ResultRec } from './types';
import { botRubric } from './grader';

type Cell = { value: string | number; type: typeof String | typeof Number; fontWeight?: 'bold' } | null;

export function sheetRows(exam: ExamRec, cls: ClassRec, results: ResultRec[]): Cell[][] {
  const crit = botRubric(exam);
  const s = (v: string, bold = false): Cell => ({ value: v, type: String, ...(bold ? { fontWeight: 'bold' as const } : {}) });
  const n = (v: number): Cell => ({ value: v, type: Number });
  const max = crit.reduce((t, c) => t + c.maxPoints, 0);
  const head: Cell[] = [s('الرقم', true), s('الطالب', true), ...crit.map((c) => s(`${c.title} (${c.maxPoints})`, true)), s(`المجموع (${max})`, true), s('الإملاء (المعلم)', true), s('ملاحظة', true)];
  const byNo = new Map(results.map((r) => [r.studentNo, r]));
  const body = cls.students.map((st): Cell[] => {
    const r = byNo.get(st.no);
    if (!r) return [n(st.no), s(st.name), ...crit.map(() => null), null, null, s('لم تُسلَّم')];
    if (r.held) return [n(st.no), s(st.name), ...crit.map(() => null), null, null, s('تحتاج تصحيحك')];
    return [n(st.no), s(st.name), ...crit.map((c) => { const x = r.criteria.find((y) => y.id === c.id); return x ? n(x.points) : null; }), n(r.points), null, s(r.flagged ? 'تحتاج مراجعة' : '')];
  });
  return [[s(`${exam.name} · ${cls.name} · ${exam.date}`, true)], head, ...body];
}

export async function buildSheet(exam: ExamRec, cls: ClassRec, results: ResultRec[]): Promise<Buffer> {
  return (await writeXlsxFile(sheetRows(exam, cls, results) as never, { rightToLeft: true } as never).toBuffer()) as Buffer;
}

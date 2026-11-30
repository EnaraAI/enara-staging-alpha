// Writes the Saudi import fixtures (Saudi pack PR 1). Run: npx tsx test/fixtures/saudi/generate.ts (from backend/).
// The real Noor / Madrasati export headers could not be verified, so these files are made up in the shapes such exports are
// described to have: Arabic headers, a merged group header over the grade components, title rows, empty rows, a footer, a
// national id column (made-up numbers), names with spelling variants (diacritics, هـ/ة, ى/ي, عبد الله, no ال), and Arabic digits.
import fs from 'fs';
import path from 'path';
import writeXlsxFile from 'write-excel-file/node';

const DIR = __dirname;
type C = { value: string | number; columnSpan?: number; fontWeight?: 'bold' } | null;
const s = (v: string | number): C => ({ value: v });
const b = (v: string, span?: number): C => ({ value: v, fontWeight: 'bold', ...(span ? { columnSpan: span } : {}) });

async function main() {
  // 1. Noor, maths, الأول المتوسط (أ): two title rows, a blank row, a two-row header with a merged "الدرجات" group.
  const header1: C[] = [b('م'), b('اسم الطالب'), b('رقم الهوية'), b('الصف'), b('الفصل'), b('الدرجات', 3), null, null, b('المجموع'), b('الغياب')];
  const header2: C[] = [null, null, null, null, null, b('المهام الأدائية والمشاركة'), b('تقويمات تحريرية'), b('اختبار نهاية الفترة'), null, null];
  const rows: (string | number)[][] = [
    ['رَاكان عبد العزيز ماجد السبيعى', '1093847561', 38, 18, 36],       // diacritics, "عبد العزيز", ى
    ['زياد العمري', '1093847562', 30, 15, 31],                          // first and family name only
    ['عمر سامي وليد الشمري', '1093847563', 25, 12, 20],
    ['ناصر سامي فيصل الرشيدي', '1093847564', 20, 10, 'غ'],               // a mark that is not a number
    ['هشام سعود نواف الحربي', '1093847565', 35, 17, 33],
    ['', '', '', '', ''],                                                 // an empty row
    ['اسامه محمد انس زهراني', '1093847567', 40, 20, 39],                 // no hamza, ه for ة, no ال
    ['مهند صالح علي القحطاني', '1093847599', 22, 11, 25],                // not in the class
    ['عمر سامي وليد الشمري', '1093847563', 25, 12, 20],                  // the same learner again (same id)
    ['بندر نواف هشام العنزي', '1093847568', 15, 8, 12],
  ];
  const data: C[][] = [
    [b('المملكة العربية السعودية - وزارة التعليم', 10), ...Array(9).fill(null)],
    [b('كشف درجات الفترة الأولى - الرياضيات - الأول المتوسط (أ)', 10), ...Array(9).fill(null)],
    Array(10).fill(null),
    header1, header2,
    ...rows.map((r, i) => (r[0] === '' ? Array(10).fill(null) : [s(i + 1), s(r[0]), s(r[1]), s('الأول المتوسط'), s('أ'), s(r[2]), s(r[3]), s(r[4]), typeof r[4] === 'number' ? s((r[2] as number) + (r[3] as number) + (r[4] as number)) : null, s(i % 3)])),
    [s('عدد الطلاب: 9'), ...Array(9).fill(null)],
  ];
  fs.writeFileSync(path.join(DIR, 'noor-math-7a.xlsx'), await writeXlsxFile(data as never, { rightToLeft: true } as never).toBuffer());

  // 2. Madrasati results (CSV with a BOM): school numbers, one with Arabic digits, a row for another subject.
  const csv = [
    'اسم الطالب,رقم الطالب,الصف,الفصل,المادة,الدرجة',
    'خالد محمد إبراهيم العمري,4470014,الأول المتوسط,ب,العلوم,88',
    'مازن سامي بدر العتيبي,٤٤٧٠٠١٥,الأول المتوسط,ب,العلوم,٧٢',
    'تركي معاذ سلطان العنزي,4470016,الأول المتوسط,ب,العلوم,55.5',
    'معاذ سعود نواف الرشيدي,4470017,الأول المتوسط,ب,الرياضيات,90',
    ',,,,,',
    'طالب غير مسجل,4479999,الأول المتوسط,ب,العلوم,60',
  ].join('\r\n');
  fs.writeFileSync(path.join(DIR, 'madrasati-science-7b.csv'), `﻿${csv}\r\n`);

  // 3. Two sheets: instructions first, then a plain one-row header (school number, name, final test, total).
  const sheet1: C[][] = [[s('تعليمات: لا تغيّر ترتيب الأعمدة.')], [s('يُرفع الملف إلى نظام نور.')]];
  const sheet2: C[][] = [
    [b('رقم الطالب'), b('الاسم'), b('اختبار نهاية الفترة'), b('المجموع')],
    [s('4470019'), s('بندر طلال بدر المطيري'), s(30), s(80)],
    [s('4470020'), s('عبدالله خالد معاذ اليامي'), s(28), s(77)],
  ];
  fs.writeFileSync(path.join(DIR, 'noor-two-sheets.xlsx'), await writeXlsxFile([{ data: sheet1, sheet: 'تعليمات', rightToLeft: true }, { data: sheet2, sheet: 'الدرجات', rightToLeft: true }] as never).toBuffer());
  console.log('fixtures written');
}
main().catch((e) => { console.error(e); process.exit(1); });

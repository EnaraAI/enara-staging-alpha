import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credentialsCsv, csvRecords, parseStaffCsv, STAFF_CSV_TEMPLATE } from './staffCsv';

test('reads quoted fields, semicolons, CRLF and a BOM', () => {
  assert.deepEqual(csvRecords('﻿a,"b, c","d ""e"""\r\n1,2,3'), [['a', 'b, c', 'd "e"'], ['1', '2', '3']]);
  assert.deepEqual(csvRecords('a;b;c\n1;2;3\n'), [['a', 'b', 'c'], ['1', '2', '3']]);
});

test('finds the columns by name in any order, in English or Arabic, and skips blank lines', () => {
  const r = parseStaffCsv('Role,Email,Name\nTeacher,sara@school.edu,Sara Ali\n\n,,\nAcademic Manager,omar@school.edu,Omar\n');
  assert.equal(r.problem, undefined);
  assert.deepEqual(r.rows, [
    { line: 2, name: 'Sara Ali', email: 'sara@school.edu', role: 'Teacher' },
    { line: 5, name: 'Omar', email: 'omar@school.edu', role: 'Academic Manager' },
  ]);
  assert.equal(parseStaffCsv('الاسم,البريد الإلكتروني,الدور\nمنى,mona@school.edu,معلمة\n').rows[0].email, 'mona@school.edu');
  assert.equal(parseStaffCsv(STAFF_CSV_TEMPLATE).rows.length, 2);
});

test('says plainly what is wrong with the file', () => {
  assert.match(parseStaffCsv('').problem!, /empty/);
  assert.match(parseStaffCsv('sara@school.edu,Teacher\n').problem!, /name, email, role/);
  assert.match(parseStaffCsv('name,email,role\n').problem!, /no people/);
  const many = 'name,email,role\n' + Array.from({ length: 51 }, (_, i) => `T,t${i}@s.edu,Teacher`).join('\n');
  assert.match(parseStaffCsv(many).problem!, /51 people\. Up to 50/);
});

test('the sign-in details file opens in a spreadsheet safely', () => {
  const out = credentialsCsv([{ name: '=HYPERLINK("x")', email: 'a@s.edu', role: 'academic_manager', password: 'Ab2c-Dd3e-Fg4h' }], 'https://lms-test.enara.app');
  assert.ok(out.startsWith('﻿name,email,role,temporary password,website\r\n'));
  assert.ok(out.includes(`"'=HYPERLINK(""x"")",a@s.edu,Academic Manager,Ab2c-Dd3e-Fg4h,https://lms-test.enara.app`));
});

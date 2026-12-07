// Seed saudi-v13 (owner go, 7 Dec 2026): the trial class 7T, its test learner tester01@ and the English course on the MOE book
// SuperGoal 1, semester 2. The seed holds titles and page numbers only; deploy/lms-test/sabook/book.json (what sa-book-load.yml reads)
// must list the same lessons. No book text anywhere in the repository.
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  buildSaudiPlan, SA_ENGLISH_BOOK, SA_ENGLISH_CURRICULUM, SA_ENGLISH_TEACHER_EMAIL, SA_TESTER_EMAIL, SA_TRIAL_GROUP, SAUDI_SCHOOL_ID, saOid,
} from '../src/maintenance/fullSeed/saudiPlan';
import { preparePlan } from '../src/maintenance/fullSeed/run';

const plan = buildSaudiPlan(new Date('2026-12-07T10:00:00Z'));
const docsOf = (m: string) => plan.docs.filter((d) => d.model === m).map((d) => d.doc as Record<string, any>);
const book = JSON.parse(readFileSync(path.join(__dirname, '../../deploy/lms-test/sabook/book.json'), 'utf8'));

describe('seed saudi-v13: the test account and the English book', () => {
  it('the English teacher, the trial class with exactly one learner, enrolled, in the Saudi demo school', () => {
    const teacher = docsOf('User').find((u) => u.email === SA_ENGLISH_TEACHER_EMAIL)!;
    expect(teacher).toMatchObject({ role: 'teacher', institutionId: SAUDI_SCHOOL_ID, status: 'active', tokenVersion: 0 });
    const tester = docsOf('User').find((u) => u.email === SA_TESTER_EMAIL)!;
    expect(tester).toMatchObject({ role: 'student', institutionId: SAUDI_SCHOOL_ID, studentId: 'STU-SA-T01', status: 'active', tokenVersion: 0 });
    expect(tester.password).toBeUndefined(); // the hash comes from the server's SEED_USER_PASSWORD at run time
    expect(docsOf('Student').filter((s) => s.batchId === SA_TRIAL_GROUP).map((s) => s.email)).toEqual([SA_TESTER_EMAIL]);
    expect(docsOf('ClassEnrollment').filter((e) => e.targetId === SA_TRIAL_GROUP).map((e) => e.studentId)).toEqual(['STU-SA-T01']);
    const course = docsOf('CourseInstance').find((c) => c.batchId === SA_TRIAL_GROUP)!;
    expect(course).toMatchObject({ curriculumId: SA_ENGLISH_CURRICULUM, visibility: 'student', instructorIds: [saOid('User:sa.english')] });
    expect(course.courseName).toMatch(/^English/); // the learner's app files it under English
    // The other classes are unchanged: no one else joins 7T, and the tester is in no other class.
    expect(docsOf('ClassEnrollment').filter((e) => e.studentId === 'STU-SA-T01')).toHaveLength(1);
  });

  it('the curriculum: one lesson per unit (and expansion), titles and pages only, written by the English teacher', () => {
    const cur = docsOf('Curriculum').find((c) => c.id === SA_ENGLISH_CURRICULUM)!;
    expect(cur).toMatchObject({ institutionId: SAUDI_SCHOOL_ID, languages: ['English'], createdBy: saOid('User:sa.english'), status: 'deployed' });
    expect(cur.chapters.map((c: { id: string; title: string; uploads: string[] }) => [c.id, c.title, c.uploads])).toEqual(SA_ENGLISH_BOOK.map((l) => [`${SA_ENGLISH_CURRICULUM}-${l.id}`, l.title, []]));
    const sabook = docsOf('SaBook').find((b) => b.curriculumId === SA_ENGLISH_CURRICULUM)!;
    expect(sabook).toMatchObject({ grade: 7, semester: 2, status: 'confirmed', subject: 'ENG' });
    expect(sabook.units[0].lessons[0]).toMatchObject({ pageFrom: 78, pageTo: 85, lessonIds: [`${SA_ENGLISH_CURRICULUM}-L1`], code: 'ENR-SA.ENG.G7.S2.U1.L1' });
    expect(preparePlan(new Date('2026-12-07T10:00:00Z'), 'hash', undefined, plan).problems).toEqual([]);
  });

  it('book.json lists the same lessons, school, course and accounts as the seed', () => {
    expect(book.lessons).toEqual(SA_ENGLISH_BOOK);
    expect(book).toMatchObject({ school: SAUDI_SCHOOL_ID, curriculumId: SA_ENGLISH_CURRICULUM, teacher: SA_ENGLISH_TEACHER_EMAIL, learner: SA_TESTER_EMAIL });
    expect(book.source.url).toMatch(/^https:\/\/www\.wajibati\.net\/.+\.pdf$/);
    // The book's pages exist: Student Book PDF pages 9-85, Workbook PDF pages 118-153, inside the 161-page file.
    for (const l of book.lessons) {
      expect(l.studentBook[0] - book.studentBookOffset).toBeGreaterThanOrEqual(1);
      expect(l.workbook[1] - book.workbookOffset).toBeLessThanOrEqual(book.source.pages);
    }
  });
});

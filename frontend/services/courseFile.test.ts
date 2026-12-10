import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COURSE_FILE_HINT, courseFileProblem } from './courseFile';

// Course material check (curriculum issue 18): the user hears why before anything uploads.
test('PDF and audio up to 50 MB pass, including files over 4.5 MB', () => {
  assert.equal(courseFileProblem({ name: 'Unit 1.pdf', size: 12 * 1024 * 1024 }), null);
  assert.equal(courseFileProblem({ name: 'listening.MP3', size: 1000 }), null);
});

test('other types and sizes get a plain reason', () => {
  assert.match(courseFileProblem({ name: 'notes.docx', size: 1000 })!, /can't be read.*PDF or audio/);
  assert.match(courseFileProblem({ name: 'README', size: 1000 })!, /can't be read/);
  assert.match(courseFileProblem({ name: 'big.pdf', size: 51 * 1024 * 1024 })!, /larger than 50 MB/);
  assert.equal(courseFileProblem({ name: 'empty.pdf', size: 0 }), 'This file is empty.');
  assert.match(COURSE_FILE_HINT, /50 MB/);
});

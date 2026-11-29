import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

// Knowledge tracing: the engine is subject-agnostic and LMS-agnostic (spec "Instructions"; plan §2, §4). Grep checks over
// backend/src/services/kt/**: no import from integrations/, no subject name, no LMS vendor name.
const dir = path.join(__dirname, '../../src/services/kt');
const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith('.ts') ? [path.join(d, e.name)] : []));

describe('services/kt is subject- and LMS-agnostic', () => {
  const all = files(dir);
  it('has files to check', () => {
    expect(all.length).toBeGreaterThan(0);
  });
  it('imports nothing from integrations/', () => {
    for (const f of all) expect(fs.readFileSync(f, 'utf8'), path.relative(dir, f)).not.toMatch(/from\s+['"][^'"]*integrations\//);
  });
  it('names no subject and no LMS', () => {
    const banned = /\b(english|arabic|math|maths|mathematics|physics|science|chemistry|biology|history|geography|moodle|canvas|blackboard|schoology|google classroom|brightspace|d2l)\b/i;
    for (const f of all) {
      const code = fs.readFileSync(f, 'utf8').replace(/\bMath\.(\w+)/g, ''); // the JavaScript Math object is not a subject
      const hit = banned.exec(code);
      expect(hit?.[0] ?? null, `${path.relative(dir, f)} names "${hit?.[0]}"`).toBeNull();
    }
  });
});

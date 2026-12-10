// Curriculum issue 15: a save sends only what changed since the editor opened,
// plus the revision it started from, so it can't overwrite someone else's save.

export interface CurriculumFormPayload {
  name: string;
  courseName: string;
  type: string;
  level: string;
  languages: string[];
  summary: string;
  description: string;
  chapters: { id: string; title: string; uploads: string[]; description: string }[];
}

interface SavedCurriculum {
  name?: string;
  courseName?: string;
  type?: string;
  level?: string;
  languages?: string[];
  summary?: string;
  description?: string;
  chapters?: { id: string; title?: string; uploads?: string[]; description?: string }[];
  revision?: number;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// The fields that differ from the saved copy, with its revision. Null when
// nothing changed, so no save is sent at all.
export function curriculumChanges(saved: SavedCurriculum, form: CurriculumFormPayload): (Partial<CurriculumFormPayload> & { revision?: number }) | null {
  const changes: Partial<CurriculumFormPayload> = {};
  for (const key of ['name', 'courseName', 'type', 'level', 'summary', 'description'] as const) {
    if ((saved[key] ?? '') !== form[key]) changes[key] = form[key];
  }
  if (!same(saved.languages ?? [], form.languages)) changes.languages = form.languages;
  const savedChapters = (saved.chapters ?? []).map((ch) => ({ id: ch.id, title: ch.title ?? '', uploads: ch.uploads ?? [], description: ch.description ?? '' }));
  if (!same(savedChapters, form.chapters)) changes.chapters = form.chapters;
  if (!Object.keys(changes).length) return null;
  return typeof saved.revision === 'number' ? { ...changes, revision: saved.revision } : changes;
}

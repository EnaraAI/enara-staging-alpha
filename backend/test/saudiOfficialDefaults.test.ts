import { describe, expect, it } from 'vitest';
import { defaultSaConfig, MADRASATI_LESSON_KEYS, SA_CONTRADICTIONS, SA_SOURCES, validateSaConfig } from '../src/saudi/config';
import { fieldOfHeader, fieldsFor } from '../src/saudi/import/headers';

// Saudi pack PR 10: the defaults checked against the official 2025-2026 documents; each with its source and edition.
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('sources', () => {
  it('official where an official document gives the value; unverified or ENARA elsewhere; every official one names title and edition', () => {
    const status = Object.fromEntries(Object.entries(SA_SOURCES).filter(([k]) => k !== 'editable').map(([k, v]) => [k, (v as { status: string }).status]));
    expect(status).toEqual({
      semesters: 'official', markDistribution: 'official', passRules: 'official', primaryMasteryLevels: 'official', classificationLevels: 'mixed', secondaryBands: 'official',
      lessonTemplate: 'mixed', behaviour: 'mixed', portfolioElements: 'official', portfolioEvidence: 'unverified', noorColumns: 'unverified', timeBaselines: 'enara',
    });
    for (const [k, v] of Object.entries(SA_SOURCES)) {
      if (k === 'editable') continue;
      const s = v as { status: string; verified: boolean; refs: { title: string; edition: string }[] };
      expect(s.verified).toBe(s.status === 'official');
      if (s.status !== 'enara') expect(s.refs.length, k).toBeGreaterThan(0);
      for (const r of s.refs) { expect(r.title).toBeTruthy(); expect(r.edition).toBeTruthy(); }
    }
    expect(SA_SOURCES.markDistribution.refs[0]).toMatchObject({ title: 'دليل توزيع درجات المواد الدراسية', edition: '2025م' });
    expect(SA_SOURCES.portfolioElements.refs[0].edition).toBe('الإصدار الثاني 2026م');
  });

  it('the two contradictions in the official texts are quoted, not resolved', () => {
    expect(SA_SOURCES.primaryMasteryLevels.contradiction).toBe(SA_CONTRADICTIONS.mastery);
    expect(SA_CONTRADICTIONS.mastery).toContain('بحصوله على (75%) على الأقل من معايير المادة، على أن تكون معايير الحد الأدنى من ضمنها');
    expect(SA_CONTRADICTIONS.mastery).toContain('بنسبة إتقان (100%)');
    expect(SA_SOURCES.behaviour.contradiction).toBe(SA_CONTRADICTIONS.absence);
    expect(SA_CONTRADICTIONS.absence).toContain('يحرم من دخول الاختبار وعليه إعادة الصف الدراسي');
    expect(SA_CONTRADICTIONS.absence).toContain('يُحرم طالب المرحلة الثانوية من الانتقال إلى الفصل التالي');
  });

  it('the Madrasati lesson-preparation fields lead the template', () => {
    expect(defaultSaConfig().lessonTemplate.slice(0, 4).map((f) => f.key)).toEqual(MADRASATI_LESSON_KEYS);
  });
});

describe('compatibility and import', () => {
  it('a config saved before PR 10 (generic formative group, old levels, no bands) still loads; new fields get the official defaults', () => {
    const old = clone(defaultSaConfig()) as any;
    old.markDistribution = [
      { category: 'math_science', label: 'الرياضيات والعلوم', components: [{ key: 'performance', label: 'المهام الأدائية والمشاركة', weight: 40 }, { key: 'written', label: 'تقويمات تحريرية', weight: 20 }, { key: 'final', label: 'اختبار نهاية الفترة', weight: 40 }] },
      { category: 'formative', label: 'المواد ذات التقويم التكويني', components: [{ key: 'performance', label: 'المهام الأدائية والمشاركة', weight: 40 }, { key: 'assessments', label: 'التقويمات', weight: 60 }] },
    ];
    old.subjects = [{ name: 'الرياضيات', category: 'math_science' }, { name: 'الفنية', category: 'formative' }];
    delete old.secondaryBands; delete old.conditionalPercent;
    const v = validateSaConfig(old);
    expect(v.conditionalPercent).toBe(20);
    expect(v.secondaryBands).toHaveLength(10);
  });

  it('import: the official 2025 component names are found; models sharing a name share one column field (with the larger maximum)', () => {
    const fields = fieldsFor(defaultSaConfig());
    expect(fieldOfHeader('المهام الأدائية والمشاركة والتفاعل', fields)).toBe('component:performance');
    expect(fieldOfHeader('تقويمات تحريرية وأدوات تقويم متنوعة', fields)).toBe('component:varied');
    expect(fieldOfHeader('تقويمات تحريرية وتطبيقات عملية', fields)).toBe('component:practical');
    const written = fields.filter((f) => f.label === 'تقويمات تحريرية');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ key: 'component:written', max: 60 });
  });
});

import { describe, expect, it } from 'vitest';
import { designFromQuery, getUiDesign } from '../../frontend/services/uiDesign';
import { groupNav, matchNav, type NavItem } from '../../frontend/components/spark/navGroups';
import { sparklinePoints } from '../../frontend/components/spark/sparkline';

// Redesign step 2 (docs/ux/UX_REDESIGN_PLAN.md): the Enara Spark shell sits behind a design switch,
// 'classic' by default. Pure functions; no browser.

const Icon = () => null;
const item = (id: string, label = id): NavItem => ({ id, label, icon: Icon });

describe('design switch (frontend services/uiDesign.ts)', () => {
  it('reads ?design= only when it names a design', () => {
    expect(designFromQuery('?design=spark')).toBe('spark');
    expect(designFromQuery('?x=1&design=classic')).toBe('classic');
    expect(designFromQuery('?design=neon')).toBeNull();
    expect(designFromQuery('')).toBeNull();
  });

  it('is classic when nothing chose a design (no browser: the classic design)', () => {
    expect(getUiDesign()).toBe('classic');
  });
});

describe('Spark sidebar groups (frontend components/spark/navGroups.ts)', () => {
  it('keeps every menu item exactly once, in the role groups, and never drops a page', () => {
    const items = ['grading', 'dashboard', 'students', 'school-insights', 'ai-chat', 'brand-new-page'].map((id) => item(id));
    const groups = groupNav(items, 'school-staff');
    const ids = groups.flatMap((g) => g.items.map((i) => i.id));
    expect(ids.sort()).toEqual(items.map((i) => i.id).sort());
    expect(groups[0]).toEqual({ title: undefined, items: [items[1]] }); // the landing page comes first, untitled
    expect(groups.find((g) => g.title === 'Teach')?.items.map((i) => i.id)).toEqual(['grading']);
    expect(groups.at(-1)).toEqual({ title: 'More', items: [items[5]] }); // a page no group names stays reachable
  });

  it('leaves out empty groups', () => {
    const groups = groupNav([item('dashboard'), item('revenue')], 'enara-team');
    expect(groups.map((g) => g.title)).toEqual([undefined, 'Money']);
  });

  it('"jump to" finds pages whose name has every word typed, any case', () => {
    const groups = groupNav([item('school-insights', 'School Insights'), item('class-insights', 'Class Insights'), item('grading', 'Grading')], 'school-staff');
    expect(matchNav(groups, 'insights').map((i) => i.id)).toEqual(['school-insights', 'class-insights']);
    expect(matchNav(groups, 'CLASS ins').map((i) => i.id)).toEqual(['class-insights']);
    expect(matchNav(groups, '   ')).toEqual([]);
  });
});

describe('KPI card trend line (frontend components/spark/sparkline.ts)', () => {
  it('spans the box: lowest value at the bottom, highest at the top', () => {
    expect(sparklinePoints([1, 3, 2], 90, 34, 2)).toBe('0,32 45,2 90,17');
  });
  it('draws a flat line for equal values and nothing for fewer than two', () => {
    expect(sparklinePoints([5, 5], 90, 34, 2)).toBe('0,32 90,32');
    expect(sparklinePoints([5])).toBe('');
  });
});

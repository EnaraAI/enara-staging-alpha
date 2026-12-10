// Redesign step 6 (docs/ux/UX_REDESIGN_PLAN.md): the ENARA team's five sections. Pure frontend module.
import { describe, expect, it } from 'vitest';
import { enaraSections } from '../../frontend/components/spark/enaraNav';

// The ENARA team menu ids (frontend/components/Layout.tsx staffMenuItems with isEnaraAdmin), every optional page on.
const ENARA_MENU = [
  'dashboard', 'live-avatars', 'revenue', 'institutions', 'contracts', 'health', 'roi', 'financials', 'audit', 'learning-objectives',
  'class-insights', 'school-insights', 'learning-events', 'integrations', 'lms', 'lms-onboarding', 'parents-admin', 'credits',
  'credit-management', 'avatar-characters',
].map((id) => ({ id, label: id }));

describe('ENARA team sections (frontend components/spark/enaraNav.ts)', () => {
  it('fits every ENARA page into five sections, Overview first, nothing under "More"', () => {
    const s = enaraSections(ENARA_MENU);
    expect(s.map((x) => x.label)).toEqual(['Overview', 'Schools', 'Money', 'Platform', 'Learning data']);
    expect(s[0].tabs[0].page).toBe('dashboard');
    expect(s.flatMap((x) => x.tabs.map((t) => t.page)).sort()).toEqual(ENARA_MENU.map((m) => m.id).sort());
  });

  it('drops pages that are switched off', () => {
    const s = enaraSections(ENARA_MENU.filter((m) => !['lms', 'lms-onboarding', 'parents-admin'].includes(m.id)));
    expect(s.find((x) => x.id === 'schools')!.tabs.map((t) => t.page)).toEqual(['institutions', 'contracts']);
    expect(s.find((x) => x.id === 'platform')!.tabs.map((t) => t.page)).not.toContain('lms');
  });
});

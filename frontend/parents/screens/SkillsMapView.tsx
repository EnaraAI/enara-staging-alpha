import React, { useState } from 'react';
import type { ProgressMap, ProgressMapSkill, SkillCounts } from '../api';
import { T, num, type Lang } from '../i18n';

// Progress map (docs/lms/PLAN_PROGRESS_MAP.md): the child's skills per subject, in plain words, for a parent. No scores: the server
// sends only learned / learning / not started and whether a review is due. Nothing is shown when the switch is off (404), when the
// school has no skills tracking, or when there are no skills yet.

const MARK: Record<string, string> = { mastered: 'achieved', learning: 'in_progress', not_started: 'not_started' };
const titleOf = (k: ProgressMapSkill, lang: Lang) => (lang === 'ar' && k.translations?.ar?.title) || k.title;

const Bar: React.FC<{ c: SkillCounts; label: string }> = ({ c, label }) => {
  const total = c.mastered + c.learning + c.not_started || 1;
  const seg = (n: number, color: string) => (n > 0 ? <i style={{ display: 'block', blockSize: '100%', inlineSize: `${(n / total) * 100}%`, background: color }} /> : null);
  return (
    <div role="img" aria-label={label} style={{ display: 'flex', blockSize: 8, borderRadius: 9999, overflow: 'hidden', background: '#eef2f6' }}>
      {seg(c.mastered, '#0c8d62')}{seg(c.learning, '#f0a92b')}
    </div>
  );
};

/** The card itself (no data fetching), so it can be rendered in tests. */
export const SkillsMapView: React.FC<{ map: ProgressMap; firstName: string; lang: Lang }> = ({ map, firstName, lang }) => {
  const t = T[lang].skillMap;
  const n = (v: number) => num(v, lang);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const total = map.totals.mastered + map.totals.learning + map.totals.not_started;
  if (!map.available || total === 0) return null;
  return (
    <section className="pp-card" aria-labelledby="pp-skillmap" data-testid="pp-skillmap" style={{ gap: 12 }}>
      <div>
        <h2 className="pp-h2" id="pp-skillmap">{t.title}</h2>
        <p className="pp-sub" style={{ marginBlockStart: 2 }}>{t.sub(firstName)}</p>
      </div>
      <Bar c={map.totals} label={t.learnedOf(n(map.totals.mastered), n(total))} />
      <p style={{ fontSize: 14 }} data-testid="pp-skillmap-total">{t.learnedOf(n(map.totals.mastered), n(total))}</p>
      {map.totals.reviewDue > 0 && <p className="pp-sub" data-testid="pp-skillmap-reviews">{t.reviewsDue(map.totals.reviewDue, n(map.totals.reviewDue))}</p>}
      {map.subjects.map((s) => {
        const count = s.skills.length;
        const shown = open[s.curriculumId] ?? map.subjects.length === 1;
        return (
          <div key={s.curriculumId} data-testid="pp-skillmap-subject" style={{ display: 'flex', flexDirection: 'column', gap: 8, borderBlockStart: '1px solid #eef2f6', paddingBlockStart: 10 }}>
            <div className="pp-row" style={{ alignItems: 'baseline' }}>
              <span style={{ fontSize: 14, fontWeight: 600 }} dir="auto">{s.name}</span>
              <span className="pp-meta">{t.learnedOf(n(s.counts.mastered), n(count))}</span>
            </div>
            <Bar c={s.counts} label={t.learnedOf(n(s.counts.mastered), n(count))} />
            <button type="button" className="pp-link" aria-expanded={shown} onClick={() => setOpen((o) => ({ ...o, [s.curriculumId]: !shown }))} style={{ alignSelf: 'flex-start', background: 'none', border: 0, padding: 0, fontSize: 13, fontWeight: 600, color: 'var(--navy)', cursor: 'pointer' }}>
              {shown ? t.hideSkills : t.showSkills(n(count))}
            </button>
            {shown && s.skills.map((k) => (
              <div className="pp-cando" key={k.id} data-state={k.state}>
                <span className={`pp-cando-mark pp-cando-mark--${MARK[k.state]}`} aria-hidden="true">{k.state === 'mastered' ? '✓' : ''}</span>
                <div style={{ flexGrow: 1 }}>
                  <p style={{ fontSize: 14, lineHeight: '20px' }} dir="auto">{titleOf(k, lang)}</p>
                  <p className={`pp-state--${MARK[k.state]}`} style={{ fontSize: 12, marginBlockStart: 2 }}>
                    {t.state[k.state]}{k.reviewDue ? ` · ${t.reviewDue}` : ''}
                  </p>
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
};

import React from 'react';
import { parentsApi, type LearnerChip } from '../api';
import { useLive } from '../useLive';
import { useP } from '../ui';
import { SkillsMapView } from './SkillsMapView';

// The parent's skills map card with its data (the view is in SkillsMapView.tsx).
export const SkillsMap: React.FC<{ learner: LearnerChip; refreshKey: number }> = ({ learner, refreshKey }) => {
  const { lang } = useP();
  const q = useLive(() => parentsApi.progressMap(learner.studentId), [learner.studentId], refreshKey);
  if (!q.data) return null; // loading, switched off (404) or failed: the rest of the page does not wait for it
  return <SkillsMapView map={q.data} firstName={learner.firstName} lang={lang} />;
};

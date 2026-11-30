import { useEffect, useRef } from 'react';
import { apiRequest } from '../services/apiService';

// Time saved (Saudi pack PR 8): a task's time in ENARA runs from opening its screen to finishing it (save / approve / share / build /
// import). The server caps it and counts finished tasks only. Off unless the school has the switch on (SaudiApp sets it).
export type TimeTask = 'lesson_plan' | 'test_analysis' | 'group_plan' | 'parent_report' | 'spec_table' | 'import';
let on = false;
export const setTimeTracking = (v: boolean) => { on = v; };

/** Starts a task when the screen opens (and again after each finish, for the next one); finish() records it. */
export function useTaskTimer(task: TimeTask, ref?: string) {
  const id = useRef<Promise<string | null> | null>(null);
  const start = () => { id.current = on ? apiRequest<{ id: string }>('POST', '/api/sa/time/start', { task, ...(ref ? { ref } : {}) }).then((r) => r.id, () => null) : Promise.resolve(null); };
  useEffect(() => { start(); }, [task, ref]); // eslint-disable-line react-hooks/exhaustive-deps
  return async () => {
    const sid = await id.current;
    if (sid) { await apiRequest('POST', `/api/sa/time/${encodeURIComponent(sid)}/done`, {}).catch(() => undefined); start(); }
  };
}

import { engineV2 } from './engineV2';
import { isFeatureEnabled, isShadowMode } from './featureFlags';
import { lessonPassages, retrieveCurriculumSources, sourcesPrompt, type RetrievedSource } from './curriculumRetrieval';
import { cleanPassage, injectionCheckOn } from './injectionCheck';
import { logger, serializeError } from '../utils/logging';
import { recordAlert } from './auditTrail';

// avatarSources: the live call's turn gets the course passages the text chat gets (curriculumRetrieval, retrieval-v1 BM25 over the
// school's extracted lesson files; school- and curriculum-scoped, document-safety gate applied), so the live teacher teaches from
// the lesson's own pages. Before this the live call saw only lesson titles in a school with the documents gate on (its files are
// 'deferred': text passages may be used, the raw file never goes to a model). No model call here: no keyword rewrite (ragRewrite
// stays text-chat only), so no spend and no wait beyond one search. When the learner's words match nothing, the current lesson's
// first passages are used instead (as reference: they do not count as a match). Never fails a turn: an error gives no passages
// and is logged.

export const avatarSourcesOn = (): boolean => engineV2('avatarSources');

const MAX_SOURCES = 3;

// Spoken replies: the passages are reference only; citation numbers are dropped from speech anyway (speechText.ts), so the model
// is asked not to write them.
export const LIVE_SOURCES_LINE =
  'This is a live spoken lesson: teach from these passages in your own short spoken sentences, at the learner\'s level. Do not read them out ' +
  'word for word, and do not say citation numbers or file names.';

export interface LiveSourceDeps {
  search?: typeof retrieveCurriculumSources;
  lesson?: typeof lessonPassages;
  allowed?: (institutionId: string) => Promise<boolean>;
}

const retrievalAllowed = async (institutionId: string) =>
  (await isFeatureEnabled(institutionId, 'learning_intelligence_enabled')) && !(await isShadowMode(institutionId));

/** The passages for one live turn, or [] (switch off, no course, retrieval off for the school, nothing found, or an error). */
export async function liveCallSources(
  params: { institutionId?: string; curriculumId?: string; lessonId?: string; query: string },
  deps: LiveSourceDeps = {},
): Promise<RetrievedSource[]> {
  return (await liveCallSearch(params, deps)).sources;
}

/**
 * The passages for one live turn, and what the search itself found (T5): `matched` counts only passages that matched the
 * learner's words, not the lesson's first passages used when nothing matched, so "not in the lesson" can still be said.
 * `searched` is false when no search ran or it failed (T4: logged), so a refusal is never based on it.
 */
export async function liveCallSearch(
  params: { institutionId?: string; curriculumId?: string; lessonId?: string; query: string },
  deps: LiveSourceDeps = {},
): Promise<{ sources: RetrievedSource[]; matched: number; searched: boolean }> {
  const none = { sources: [] as RetrievedSource[], matched: 0, searched: false };
  if (!avatarSourcesOn() || !params.institutionId || !params.curriculumId) return none;
  try {
    if (!(await (deps.allowed ?? retrievalAllowed)(params.institutionId))) return none;
    const scope = { institutionId: params.institutionId, curriculumId: params.curriculumId };
    const query = params.query.trim();
    let sources = query
      ? await (deps.search ?? retrieveCurriculumSources)({ ...scope, query: params.query, lessonId: params.lessonId, k: MAX_SOURCES })
      : [];
    const matched = sources.length;
    if (!sources.length && params.lessonId) sources = await (deps.lesson ?? lessonPassages)({ ...scope, lessonId: params.lessonId, max: MAX_SOURCES });
    if (injectionCheckOn()) sources = sources.map((s) => ({ ...s, text: cleanPassage(s.text).text }));
    return { sources: sources.slice(0, MAX_SOURCES), matched, searched: Boolean(query) };
  } catch (error) {
    logger.warn('avatar_retrieval_failed', { curriculumId: params.curriculumId, error: serializeError(error) });
    void recordAlert('tutor_retrieval_failed', 'warning', { channel: 'live', curriculumId: params.curriculumId }, params.institutionId).catch(() => undefined);
    return none;
  }
}

/** The system text for a live turn's passages (undefined when there are none). */
export const liveSourcesPrompt = (sources: RetrievedSource[]): string | undefined =>
  sources.length ? `${sourcesPrompt(sources)}\n${LIVE_SOURCES_LINE}` : undefined;

// arabicRegister (owner, 5 Dec 2026): the tutor answers an Arabic-speaking learner in the Arabic the learner uses: formal Arabic
// (fusha) or Egyptian. Decided by code from the learner's own words (a fixed list of common Egyptian-only words); a short answer
// (a number, one word) keeps the register of the learner's earlier messages. English lessons are not affected (English-only rule).
// Switch: ENARA_ENGINE_V2 `arabicRegister` (named-only). Off: the call keeps "Egyptian Arabic" and the chat is unchanged.
const EG = 'مش|عايز|عايزة|عاوز|عاوزة|ازاي|إزاي|ليه|ده|دي|دول|كده|كدا|بتاع|بتاعت|ايه|إيه|عشان|علشان|دلوقتي|لسه|طب|أوي|اوي|بص|مفيش|فين|امتى|إمتى|برضه|برضو|اللي|كويس|يلا|تاني|معلش|شوية|احنا|إحنا';
const EG_RE = new RegExp(`(?<![ء-ي])(${EG})(?![ء-ي])`, 'g');
const AR_WORD = /[ء-ي]{2,}/g;
export type ArabicRegister = 'egyptian' | 'fusha';
/** The register of one message, or null when it cannot tell (not Arabic, or fewer than 3 Arabic words with no Egyptian word). */
export function registerOf(text: string): ArabicRegister | null {
  const words = text.match(AR_WORD)?.length ?? 0;
  if (!words) return null;
  if (text.match(EG_RE)?.length) return 'egyptian';
  return words >= 3 ? 'fusha' : null;
}
/** The register to reply in: the latest learner message that tells, else null (no Arabic from the learner yet). */
export function replyRegister(latest: string, earlier: string[] = []): ArabicRegister | null {
  for (const t of [latest, ...[...earlier].reverse()]) { const r = registerOf(t); if (r) return r; }
  return null;
}
export const registerName = (r: ArabicRegister | null): string => (r === 'fusha' ? 'Modern Standard Arabic (fusha), simple and clear' : 'Egyptian Arabic');
/** The chat rule line: only when the learner writes Arabic. */
export function registerLine(r: ArabicRegister | null): string | undefined {
  if (!r) return undefined;
  return r === 'fusha'
    ? 'Language of this reply: the student writes in formal Arabic (fusha). Reply in simple, clear Modern Standard Arabic. Do not use Egyptian colloquial words.'
    : 'Language of this reply: the student writes in Egyptian Arabic. Reply in natural Egyptian Arabic (the way an Egyptian teacher speaks). Do not switch to formal Arabic (fusha) words such as "لماذا", "ماذا", "هذا", "الآن", "جيد".';
}

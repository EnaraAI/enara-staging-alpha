// The Modal workspaces our lms-test services may live on (8 Dec 2026: the enaraai workspace was disabled and the live services moved
// to the second account, docs/lms/MODAL_MOVE.md). Service addresses are checked against these names only.
// Service keys: each service's Bearer is derived from MAINTENANCE_CI_TOKEN with its own label (HMAC-SHA256), the same scheme as
// enara-voice ("enara-voice/v1") and enara-listen ("enara-listen/v1"); the Modal side sets the same value into the service's Modal
// secret from the GitHub secret LMSTEST_MAINTENANCE_TOKEN, so no key is set by hand anywhere.
import { createHmac } from 'crypto';

export const MODAL_WORKSPACES = ['enaraai', 'mohamedsaberelkholy'] as const;
/** Regex source for "<one of our workspaces>" in a Modal host name. */
export const MODAL_WS = `(?:${MODAL_WORKSPACES.join('|')})`;

// Workspaces that are switched off (8 Dec 2026: enaraai disabled). A service address on one of them is treated as not set: the tutor
// model's fallback still pointed at enaraai's DeepSeek after the move, so a failing turn waited on a dead address before it failed
// (latency fix Part 1, owner 9 Dec 2026). Remove a name here when its workspace is back.
export const DISABLED_MODAL_WORKSPACES: readonly string[] = ['enaraai'];
export const onDisabledWorkspace = (url: string): boolean => DISABLED_MODAL_WORKSPACES.some((w) => url.trim().toLowerCase().startsWith(`https://${w}--`));

export const deriveServiceKey = (ciToken: string, label: string): string => createHmac('sha256', ciToken).update(label).digest('hex');

/** The derived key for `label`, or '' when MAINTENANCE_CI_TOKEN is missing or short. */
export function derivedKey(label: string, env: NodeJS.ProcessEnv = process.env): string {
  const ci = (env.MAINTENANCE_CI_TOKEN || '').trim();
  return ci.length >= 32 ? deriveServiceKey(ci, label) : '';
}

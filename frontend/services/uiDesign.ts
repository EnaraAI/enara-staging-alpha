// The design switch (docs/ux/UX_REDESIGN_PLAN.md): 'classic' is today's design and stays the default;
// 'spark' is the Enara Spark redesign, built step by step behind this switch. Going back is flipping it:
// no code change and no deploy.
//
// How it is set, strongest first:
//   1. the address: ?design=spark or ?design=classic (kept for the next visits in this browser)
//   2. this browser's last choice (localStorage)
//   3. 'classic'

export type UiDesign = 'classic' | 'spark';

const KEY = 'enara_ui_design';
export const UI_DESIGN_EVENT = 'enara-ui-design';

const isDesign = (v: unknown): v is UiDesign => v === 'classic' || v === 'spark';

/** Reads ?design= from a query string, if it names a design. */
export function designFromQuery(search: string): UiDesign | null {
  try {
    const v = new URLSearchParams(search).get('design');
    return isDesign(v) ? v : null;
  } catch {
    return null;
  }
}

export function getUiDesign(): UiDesign {
  if (typeof window === 'undefined') return 'classic';
  const fromUrl = designFromQuery(window.location.search);
  if (fromUrl) {
    try { localStorage.setItem(KEY, fromUrl); } catch { /* storage unavailable */ }
    return fromUrl;
  }
  try {
    const saved = localStorage.getItem(KEY);
    if (isDesign(saved)) return saved;
  } catch { /* storage unavailable */ }
  return 'classic';
}

export function setUiDesign(design: UiDesign): void {
  try { localStorage.setItem(KEY, design); } catch { /* storage unavailable */ }
  // Drop ?design= so the address does not override the new choice on reload.
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('design')) {
      url.searchParams.delete('design');
      window.history.replaceState(window.history.state, '', url.toString());
    }
  } catch { /* no URL API */ }
  window.dispatchEvent(new Event(UI_DESIGN_EVENT));
}

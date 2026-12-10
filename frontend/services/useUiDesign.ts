// React hook for the design switch (services/uiDesign.ts).
import { useEffect, useState } from 'react';
import { getUiDesign, UI_DESIGN_EVENT, type UiDesign } from './uiDesign';

/** The current design; re-renders when setUiDesign() changes it. */
export function useUiDesign(): UiDesign {
  const [design, setDesign] = useState<UiDesign>(getUiDesign);
  useEffect(() => {
    const on = () => setDesign(getUiDesign());
    window.addEventListener(UI_DESIGN_EVENT, on);
    window.addEventListener('storage', on);
    return () => { window.removeEventListener(UI_DESIGN_EVENT, on); window.removeEventListener('storage', on); };
  }, []);
  return design;
}

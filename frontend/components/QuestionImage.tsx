import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

// A question's image (Saudi pack PR 14): shown above the options at the width of the card (phone width included), with its alt text.
// Tapping it opens a larger view; Escape, the close button or a tap outside closes it. Works inside the LMS (Moodle) iframe and in RTL:
// the overlay is fixed to the frame's own viewport and the direction follows the content.
export type QuestionImageData = { url: string; alt: string };

export const QuestionImage: React.FC<{ image: QuestionImageData; testId?: string }> = ({ image, testId }) => {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="block w-full mt-3 rounded-lg border border-slate-200 bg-white p-1 cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-teal-600" aria-label={`تكبير الصورة: ${image.alt}`} data-testid={testId}>
        <img src={image.url} alt={image.alt} loading="lazy" className="block max-w-full h-auto mx-auto" style={{ maxHeight: '60vh' }} />
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[1100] bg-black/80 flex items-center justify-center p-2 sm:p-6" role="dialog" aria-modal="true" aria-label={image.alt} onClick={() => setOpen(false)} data-testid={testId ? `${testId}-zoom` : undefined}>
          <img src={image.url} alt={image.alt} className="max-w-full max-h-full object-contain bg-white rounded" onClick={(e) => e.stopPropagation()} />
          <button type="button" onClick={() => setOpen(false)} className="absolute top-2 end-2 min-w-[44px] min-h-[44px] rounded-full bg-white text-slate-900 text-lg font-bold" aria-label="إغلاق">×</button>
        </div>,
        document.body,
      )}
    </>
  );
};

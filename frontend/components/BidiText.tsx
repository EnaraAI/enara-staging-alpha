import React from 'react';

// Right-to-left runs (Arabic, Hebrew) inside a left-to-right sentence, each isolated in <bdi>, so neighbouring punctuation and
// numbers stay where they belong ("Practise <Arabic title>: 2 of 3 ..." no longer shows as "Practise 2 :<title> of 3 ...").
// A run is RTL letters with the spaces and Arabic punctuation between them; it starts and ends on a letter. Display only.
const RTL = '֐-ࣿיִ-﷿ﹰ-﻿';
const RUN = new RegExp(`([${RTL}](?:[${RTL}\\s،؛؟]*[${RTL}])?)`, 'g');

/** The text with each right-to-left run wrapped in <bdi>; plain text stays a string. */
export function isolateRtl(text: string | null | undefined): React.ReactNode {
  if (!text) return text ?? null;
  const parts = text.split(RUN);
  if (parts.length === 1) return text;
  return parts.map((p, i) => (i % 2 === 1 ? <bdi key={i}>{p}</bdi> : p)).filter((p) => p !== '');
}

export const BidiText: React.FC<{ text: string | null | undefined }> = ({ text }) => <>{isolateRtl(text)}</>;

// The other way round: Latin runs (a product name such as "Safe Exam Browser") inside a right-to-left sentence, each
// isolated left to right and kept on one line, so the brackets, quotes and full stop around them follow the Arabic.
const LTR_RUN = /([A-Za-z](?:[A-Za-z0-9 .'’-]*[A-Za-z0-9])?)/g;

/** The text with each Latin run wrapped in <bdi dir="ltr"> (unbroken); text with no Latin stays a string. */
export function isolateLtr(text: string | null | undefined): React.ReactNode {
  if (!text) return text ?? null;
  const parts = text.split(LTR_RUN);
  if (parts.length === 1) return text;
  return parts.map((p, i) => (i % 2 === 1 ? <bdi key={i} dir="ltr" style={{ whiteSpace: 'nowrap' }}>{p}</bdi> : p)).filter((p) => p !== '');
}

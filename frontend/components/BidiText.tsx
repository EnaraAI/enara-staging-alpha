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

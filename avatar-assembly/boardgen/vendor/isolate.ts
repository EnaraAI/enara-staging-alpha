const EQUATION_RUN = /[0-9A-Za-z][0-9A-Za-z.,²³√()\s]*(?:\s*[-+−×÷=*/<>≤≥^]\s*[0-9A-Za-z.,²³√()]+)+/g;

export function isolateEquations(html: string): string {
  if (!/[\u0600-\u06FF]/.test(html)) return html;
  let inSvg = 0;
  const out = html
    .split(/(<[^>]+>)/)
    .map((part) => {
      if (part.startsWith('<')) {
        if (/^<svg\b/i.test(part)) inSvg += 1;
        else if (/^<\/svg>/i.test(part)) inSvg = Math.max(0, inSvg - 1);
        return part;
      }
      if (inSvg) return part;
      return part.replace(EQUATION_RUN, (run) => {
        const trimmed = run.trim();
        const lead = run.slice(0, run.indexOf(trimmed));
        const trail = run.slice(run.indexOf(trimmed) + trimmed.length);
        return `${lead}<bdi dir="ltr">${trimmed}</bdi>${trail}`;
      });
    })
    .join('');
  return '<style>bdi{unicode-bidi:isolate}svg text{unicode-bidi:plaintext}</style>' + out;
}

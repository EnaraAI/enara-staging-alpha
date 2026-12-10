// The trend line maths for <Sparkline> (kept free of React so unit tests can import it).
/** Points for a small trend line: the values scaled into a w×h box (higher value = higher on screen). */
export function sparklinePoints(values: number[], w = 90, h = 34, pad = 2): string {
  if (values.length < 2) return '';
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((v, i) => `${Math.round((i * w) / (values.length - 1))},${Math.round(h - pad - ((v - min) / span) * (h - pad * 2))}`)
    .join(' ');
}

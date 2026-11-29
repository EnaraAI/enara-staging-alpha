// Turns backend/sim/kt/run.json into ktSim.ts arguments, validating every value (the workflow passes the output to the shell).
// Usage: node sim/kt/args.cjs [run|merge]
const c = require('./run.json');
const out = [];
const int = (k, req) => { if (c[k] === undefined && !req) return; if (!Number.isInteger(c[k]) || c[k] < 0 || c[k] > 100000) throw new Error(`run.json ${k}`); out.push(`--${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(c[k])); };
if (!/^[a-z0-9-]{1,40}$/.test(c.label)) throw new Error('run.json label');
for (const k of ['learners', 'continuous', 'turns', 'seed']) int(k, true);
for (const k of ['sessions', 'days', 'perWeek', 'h']) int(k, false);
if (process.argv[2] !== 'merge') int('concurrency', true);
if (c.variant !== undefined) { if (!/^v[0-9]-[a-z]{1,10}$/.test(c.variant)) throw new Error('run.json variant'); out.push('--variant', c.variant); }
if (c.spacing !== undefined) { if (!['on', 'off'].includes(c.spacing)) throw new Error('run.json spacing'); out.push('--spacing', c.spacing); }
console.log(out.join(' '));

// Ask Vercel to verify saudi.enara.app on enara-lms-test and print its status (no secrets printed).
const TEAM = 'team_fHEDYVPWJ218PaXEBwnBMFvk';
const PROJECT = 'prj_tuRpwEJLz1dEQOj6RSEk2xUpqtIn';
const DOMAIN = 'saudi.enara.app';
const token = process.env.VERCEL_TOKEN;
if (!token) throw new Error('VERCEL_TOKEN missing');
const api = async (method, path) => {
  const r = await fetch(`https://api.vercel.com${path}${path.includes('?') ? '&' : '?'}teamId=${TEAM}`, { method, headers: { Authorization: `Bearer ${token}` } });
  const body = await r.json().catch(() => ({}));
  return { status: r.status, body };
};
const v = await api('POST', `/v9/projects/${PROJECT}/domains/${DOMAIN}/verify`);
console.log('verify:', v.status, JSON.stringify({ verified: v.body.verified, error: v.body.error?.code, verification: v.body.verification }));
const d = await api('GET', `/v9/projects/${PROJECT}/domains/${DOMAIN}`);
console.log('domain:', d.status, JSON.stringify({ name: d.body.name, verified: d.body.verified, verification: d.body.verification }));
const c = await api('GET', `/v6/domains/${DOMAIN}/config`);
console.log('config:', c.status, JSON.stringify({ misconfigured: c.body.misconfigured, configuredBy: c.body.configuredBy }));

import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../services/apiService';

// The school's own logo beside ENARA's in the header (GET /api/school-brand; owner, 6 Dec 2026). Fetched once per page load and
// shared; nothing shows while it loads, when the school has no logo, or on any error.
type Brand = { school: { id: string; name: string } | null; logoDataUrl: string | null };
let cached: Promise<Brand | null> | null = null;
const load = () => (cached ??= apiRequest<Brand>('GET', '/api/school-brand').catch(() => null));

export const SchoolLogo: React.FC<{ className?: string; size?: number }> = ({ className, size = 36 }) => {
  const [b, setB] = useState<Brand | null>(null);
  useEffect(() => { let on = true; load().then((x) => { if (on) setB(x); }); return () => { on = false; }; }, []);
  if (!b?.logoDataUrl || !/^data:image\/(png|jpeg);base64,/.test(b.logoDataUrl)) return null;
  return <img src={b.logoDataUrl} alt={b.school?.name ?? ''} title={b.school?.name ?? ''} data-testid="school-logo" className={className} style={{ height: size, width: 'auto', objectFit: 'contain' }} />;
};

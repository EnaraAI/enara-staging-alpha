import bonemap from '../../config/bonemap.json';

/**
 * Bone-name normalisation shared by the loader, IK and retargeting.
 * `config/bonemap.json` maps canonical (Mixamo) names to the names other
 * humanoid rigs use (CC4, Unreal, VRM, Biped …), so a new skeleton needs a
 * JSON entry, not code.
 */
const norm = (s: string) => s.replace(/^mixamorig\d*[:_]?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();

const alias = new Map<string, string>();
for (const [canon, names] of Object.entries(bonemap as Record<string, string[] | string>)) {
  if (canon.startsWith('_') || !Array.isArray(names)) continue;
  alias.set(norm(canon), norm(canon));
  for (const n of names) alias.set(norm(n), norm(canon));
}

/** Canonical lower-case key of a bone name ("CC_Base_R_Upperarm" → "rightarm"). */
export function canonicalBoneKey(name: string): string {
  const k = norm(name);
  return alias.get(k) ?? k;
}

// A person's initials for an avatar. Latin names: the first letters of the first and the last name ("Reem Al Harbi" → "RH").
// Arabic names: the first letter of the first name and of the family name, apart, so they never join into a word
// ("راكان عبدالله السبيعي" → "ر س"); the article "ال" of a family name is skipped (السبيعي → س). One name: one letter.

const ARABIC = /[؀-ۿ]/;

export function nameInitials(name: string | null | undefined): string {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = words[0];
  const last = words.length > 1 ? words[words.length - 1] : null;
  if (ARABIC.test(first)) {
    const family = last && last.startsWith('ال') && last.length > 3 ? last.slice(2) : last;
    return [first[0], family?.[0]].filter(Boolean).join(' ');
  }
  return [first[0], last?.[0]].filter(Boolean).join('').toUpperCase();
}

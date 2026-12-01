# Hand check: 50 samples (1 Dec 2026)

Checked by the Tutor-track Claude session, reading each change. The sample ids are random (seed 5050): 40 injected variants and 10 clean answers.

## Round 1, on an earlier version of the injectors (a different seed-50 sample)
5 of 40 injected changes were not real errors of their kind, so the rules were tightened:
- **Gender:** ة dropped from a noun, which changes the word rather than breaking agreement (ومراجعة→ومراجع, الظاهرة→الظاهر, والصناعة→والصناع, والسعادة→والسعاد). Now only ـية adjectives and a list of common adjectives, never after و.
- **Case endings:** ون→ين hit a non-plural (التعاون→التعاين). Now only sound masculine plurals ال+م… (المعلمون↔المعلمين).
- **Punctuation:** a dropped comma is often not an error in Arabic. Now only a missing full stop.
- **Colloquial:** عندما→لما is ambiguous (لمّا is also فصحى) and was removed.

## Round 2, the final injectors (`inject.py` as committed)
- **Injected: 39 of 40 were real errors of the stated kind and criterion.** The one exception (sample 13) was a هذا→هذه swap that agreed again with a colloquial word placed after it (الموية). That order is now blocked in both directions, and a scan of all 2,717 rows finds no such pair.
- **Clean: 10 of 10 had no error** in hamza, ة/ى, case endings, agreement, punctuation or colloquial words. One quotes a Quran verse (public domain).

The labels follow the written mapping applied to the recorded errors.

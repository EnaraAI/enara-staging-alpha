"""Unit checks for listen.py that need no GPU or model (run in the enara-listen workflow before the deploy):
the context decode sends only the new words of a short piece after a pause, and the named settings exist."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import listen  # noqa: E402

CASES = [  # (decode of previous + new piece, previous final, words to send)
    ("twentieth-century research has shown that there are two pools of genetic variation hidden and expressed",
     "the century research has shown that there are two poors of genetic variation", "hidden and expressed"),
    ("the smaller the rossby number the less active the star with respect to magnetic reversals",
     "and the rossby number the less active the star", "with respect to magnetic reversals"),
    ("مناخلينه ودى السمنه بتاعتنا جنده ازاي سكر وبعدين", "مناخلينه ودى السمنه بتاعتنا جنده ازاى", "سكر وبعدين"),
    ("قامت فرقة ايروسميث بإلغاء باقي حفلاتهم", "قامت فرقة إيروسميث بالغاء", "باقي حفلاتهم"),
    ("what is what is what is the answer", "what is what is", "what is the answer"),
    ("totally different words here", "the century research has shown", "totally different words here"),  # never lose words
    ("and the rossby number", "", "and the rossby number"),
]


def main():
    bad = 0
    for full, ctx, want in CASES:
        got = listen.strip_context(full, ctx)
        if got != want:
            bad += 1
            print("FAIL", repr(full), repr(ctx), "->", repr(got), "want", repr(want))
    for name in ("today", "fewer_partials", "finals_only"):
        assert name in listen.PRESETS, name
    assert listen.PRESETS["today"]["context"] == 0 and listen.PRESETS["fewer_partials"]["partial_every"] == 1.6
    print(f"listen unit checks: {len(CASES) - bad}/{len(CASES)} ok")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()

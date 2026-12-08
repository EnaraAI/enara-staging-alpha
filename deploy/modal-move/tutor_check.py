"""Read only, $0: the tutor relay's per-day usage (Modal Dict), and the Gemma weights folder on avatar-hybrid-work. No container start."""
import sys
import modal

label = sys.argv[1]
if label == "new":
    try:
        d = modal.Dict.from_name("tutor-relay-usage")
        for k, v in sorted(d.items()):
            print(f"[{label}] RELAY_USAGE {k} {v}")
    except Exception as e:  # noqa: BLE001
        print(f"[{label}] RELAY_USAGE unreadable {type(e).__name__}")
for p in ("/hf_llm",):
    try:
        ents = modal.Volume.from_name("avatar-hybrid-work").listdir(p, recursive=True)
        fs = [e for e in ents if "FILE" in str(e.type) or int(getattr(e.type, "value", 0) or 0) == 1]
        print(f"[{label}] GEMMA_WEIGHTS avatar-hybrid-work:{p} files {len(fs)} {sum(e.size for e in fs)/1e9:.1f} GB")
    except Exception as e:  # noqa: BLE001
        print(f"[{label}] GEMMA_WEIGHTS avatar-hybrid-work:{p} not there ({type(e).__name__})")

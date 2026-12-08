"""Prints the export line of the setting the listen check expects (listen.json, as live)."""
import sys
sys.path.insert(0, "deploy/modal/enara-listen")
import listen  # noqa: E402
s = listen.load_settings()
print(f"export ENARA_LISTEN_WANT_PROCS={s['procs']} ENARA_LISTEN_WANT_PRESET={s['preset']} "
      f"ENARA_LISTEN_WANT_DECODE={s['decode']} ENARA_LISTEN_WANT_EN={1 if s['en']['on'] else 0}")

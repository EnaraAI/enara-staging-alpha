"""Keeps the timing lines of Modal app logs (9 Dec 2026 streaming diagnosis): each sentence piece the avatar worker took (room, seq,
bytes, mime, final; the spoken text is cut off), each session's own numbers (AV_SESSION_JSON: lags, stale, bad audio, per-sentence
queue -> air), and voice request lines. No text, no tokens."""
import json
import re
import sys

KEEP = re.compile(r"chat/completions|sentence av-|AV_SESSION_JSON|tts|TTS|voice|stream|warm|ttfa|rtf|POST|seq", re.I)
for ln in sys.stdin:
    ln = ln.rstrip("\n")
    if not KEEP.search(ln) or re.search(r"[؀-ۿ]", ln) and "AV_SESSION_JSON" not in ln:
        continue
    ln = re.sub(r" text '.*$| text \".*$", "", ln)
    if "AV_SESSION_JSON" in ln:
        pre, js = ln.split("AV_SESSION_JSON", 1)
        try:
            j = json.loads(js)
            keep = {k: j.get(k) for k in ("end", "connect_s", "first_frame_s", "on_air_s", "says", "stale", "bad_audio", "interrupts", "late", "late_max_ms", "say_lag_ms", "chunks")}
            keep["sentences"] = [{k: x.get(k) for k in ("seq", "s", "final", "queued_to_ready_ms", "queued_to_air_ms")} for x in j.get("sentences", [])]
            ln = pre + "AV_SESSION_JSON " + json.dumps(keep)
        except Exception:
            ln = pre + "AV_SESSION_JSON (unparsed)"
    if re.search(r"(sk|tok|Bearer|secret)[-_ :=]+[A-Za-z0-9]{16,}", ln):
        continue
    print(ln[:4000])

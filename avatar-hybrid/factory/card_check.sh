#!/usr/bin/env bash
# Factory stage g: the card check of .github/workflows/avatar-live-musetalk.yml (mode check) with the teacher under
# test as the card's teacher. Test app avatar-live-load4f only (the gateway sends "load" lessons there), the driver
# avatar-live-mt-driver; production avatar-live-body is never touched. The teacher's character block (his set,
# materials, UNet, head mask) reaches the test app as AV_LOAD_CHAR (modal_live.py TEST_CID); everything else is
# live.json's musetalk settings, as the live card runs. Both apps are stopped at the end, whatever happened.
#   env: AV_LOAD_CHAR (json), FAC_CASES (e.g. "13"), FAC_SECS, FAC_OUT; MODAL_TOKEN_* (new workspace) from the job
# No secret is printed (F filters the Modal output).
set -eo pipefail
J=avatar-hybrid/live.json; R=musetalk
F=${F:-'token|secret|password|libwebrtc'}
O=${FAC_OUT:-out/card}; mkdir -p "$O/load"
DRIVER=avatar-live-mt-driver
stop() {
  modal app stop -y avatar-live-load4f 2>&1 | grep -viE "$F" || true
  modal app stop -y "$DRIVER" 2>&1 | grep -viE "$F" || true
}
trap stop EXIT
n=$(modal container list --json 2>/dev/null | jq '[.[] | select((.["App Name"] // .app_name // "") == "avatar-live-load4f")] | length' || echo 0)
[ "${n:-0}" = 0 ] || { echo "avatar-live-load4f has $n running container(s): busy, not deploying"; trap - EXIT; exit 1; }
export AV_APP_NAME=avatar-live-load4f AV_BODY=1 AV_LOAD=1 AV_LOAD_SHARED=1 AV_RENDERER=$R
export AV_FPS_OUT=$(jq -r .fps_out $J) AV_SPAN=$(jq -r .span $J) AV_DELAY_S=$(jq -r .delay_s $J)
export AV_LOAD_SLOTS=$(jq -r ".$R.per_card" $J) AV_LOAD_CPU=$(jq -r ".$R.card_cpu" $J) AV_LOAD_MEM=32768 AV_BATCH=$(jq -r ".$R.batch" $J)
export AV_MT_GATHER_MS=$(jq -r ".$R.gather_ms // 40" $J) AV_MT_PHASES=$(jq -r ".$R.phases // 1" $J) AV_MT_TRT=$(jq -r ".$R.trt // 0" $J) AV_MT_PIPE2=$(jq -r ".$R.pipe2 // 0" $J)
export AV_LOGO_POS=$(jq -r .logo.pos $J) AV_LOGO_HEIGHT_1080=$(jq -r .logo.height_1080 $J) AV_LOGO_ALPHA=$(jq -r .logo.alpha $J) AV_LOGO_MARGIN_1080=$(jq -r .logo.margin_1080 $J)
export AV_FRAMING=$(jq -r '.framing // "half_body"' $J) AV_MT_HD=$(jq -r ".$R.hd // 0" $J) AV_MT_HD_SCALE=$(jq -r ".$R.hd_scale // 1.25" $J)
export AV_MT_UNET=$(jq -r ".$R.unet // \"\"" $J) AV_MT_LISTEN=$(jq -r ".$R.listen // \"loop\"" $J) AV_MT_LIVE_MOTION="$(jq -c ".$R.live_motion // {}" $J)"
export AV_AUDIO_LEAD_S=$(jq -r ".$R.audio_lead_s // 0" $J)
[ "$AV_FRAMING" = head ] && [ "$AV_MT_HD" = 1 ] || { echo "CARD_CHECK needs live.json framing head + hd 1 (the factory sets are HD head sets)"; exit 1; }
echo "CARD_CHECK teacher $(echo "$AV_LOAD_CHAR" | jq -r '.teacher + " " + .id + " unet " + .unet') cases ${FAC_CASES:-13} x ${FAC_SECS:-60} s"
modal deploy avatar-hybrid/modal_live.py 2>&1 | grep --line-buffered -viE "$F" | grep --line-buffered -vE "^\s*(├|└|│)"
nohup setsid bash -c "timeout 3600 modal app logs -f avatar-live-load4f 2>&1 | grep --line-buffered -viE '$F' | cut -c1-600 > $O/applog.txt" >/dev/null 2>&1 &
# boot probe: one card, the MuseTalk child must start ON THE TEACHER UNDER TEST
python3 - <<'PY' | tee "$O/probe.txt" &
import json, os, modal
b = modal.Cls.from_name("avatar-live-load4f", "TeacherLoad")().stats.remote()["boot"]
print("PROBE " + json.dumps(b, default=str)[:3000])
ok = b.get("renderer") == "musetalk" and b.get("mode") == "body" and b.get("slots") == b.get("wanted")
raise SystemExit(0 if ok else 1)
PY
P=$!; t=0; rc=0
while kill -0 $P 2>/dev/null; do
  sleep 10; t=$((t+10))
  if [ $t -ge 900 ]; then echo "PROBE_HANG no answer after 900 s"; kill $P; rc=3; break; fi
  if grep -qE "Traceback|musetalk failed|did not start|failed during startup|crash-looping|OOM|Killed|factory teacher" "$O/applog.txt" 2>/dev/null; then
    sleep 15; kill -0 $P 2>/dev/null && { echo "PROBE_FAIL error in the app log"; kill $P; rc=4; break; }
  fi
done
[ $rc = 0 ] && { wait $P || rc=$?; }
grep -E "AV_RENDERER|MT_BOOT|MT_TRT|LOAD_BOOT|Traceback|rror" "$O/applog.txt" | cut -c1-400 | tail -20 || true
[ $rc = 0 ] || exit $rc
env -u AV_APP_NAME AV_APP_NAME=$DRIVER AV_VIEWER_CPU=2 modal run avatar-hybrid/modal_live.py::cardload --out "$O/load" --cases "${FAC_CASES:-13}" --secs "${FAC_SECS:-60}" --rec-s 15 --app-name avatar-live-load4f 2>&1 \
  | grep --line-buffered -viE "$F" | grep --line-buffered -E "CARD_|Error|rror|Traceback" | cut -c1-2500
python3 - "$O" <<'PY'
import glob, json, os, sys
O = sys.argv[1]
bars = json.load(open("avatar-hybrid/teachers/_factory.json"))["bars"]
ok_all, rows = True, []
for f in sorted(glob.glob(f"{O}/load/load*.json")):
    if "room" in f:
        continue
    c = json.load(open(f)); n = c["n"]; rs = c["rooms"]
    ws = [x.get("worker") or {} for x in rs]
    secs = max([w.get("on_air_s", 0) for w in ws] + [1])
    und = sum(w.get("late", 0) for w in ws) / max(1, n) / (secs / 60)
    fps = min([x.get("recv_fps", 0) for x in rs] + [99]); gaps = sum(x.get("video_gaps_over_200ms", 0) for x in rs)
    good = sum(1 for x in rs if x.get("worker") and not x.get("error"))
    sets = sorted({str(w.get("mt_set") or w.get("renderer")) for w in ws})
    ok = good >= bars["card_rooms_ok"] and fps >= bars["card_fps_min"] and und < bars["card_underruns_per_min_max"]
    ok_all &= ok
    rows.append({"lessons": n, "rooms_ok": good, "fps_min": fps, "underruns_per_student_min": round(und, 2), "gaps_over_200ms": gaps,
                 "late_chunks": sum(w.get("late", 0) for w in ws), "sets": sets, "pass": ok})
    print(f"CARD {'PASS' if ok else 'FAIL'} level {n}: rooms {good}/{n}, viewer fps min {fps}, underruns {und:.1f}/student/min, "
          f"gaps>200ms {gaps}, late chunks {rows[-1]['late_chunks']}, sets {sets}")
json.dump({"pass": ok_all and bool(rows), "levels": rows}, open(f"{O}/card.json", "w"), indent=1)
raise SystemExit(0 if ok_all and rows else 6)
PY

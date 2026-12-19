#!/usr/bin/env bash
# The live half-body teacher on lms-test (Modal app avatar-live-body), used by .github/workflows/avatar-live-musetalk.yml.
#   deploy_body.sh deploy <renderer>   deploy avatar-live-body with live.json's settings for that renderer
#   deploy_body.sh health <renderer>   wake the card with one short lesson (not measured; prints the cold start), then
#                                       one measured real lesson through the gateway: lesson ok, no errors, this renderer,
#                                       viewer >= 15 fps (measured from the first video frame); exit 0 = healthy
#   deploy_body.sh warm                 keep live.json "warm_cards" cards always up (0 = none; each costs a card-hour per hour)
# Nothing secret is printed (F filters the Modal output). Times in Cairo.
set -eo pipefail
J=avatar-hybrid/live.json
F=${F:-'token|secret|password|libwebrtc'}
DRIVER=${DRIVER:-avatar-live-mt-driver}
cmd=$1; R=$2
mkdir -p out/health

case "$cmd" in
deploy)
  export AV_APP_NAME=avatar-live-body AV_BODY=1 AV_RENDERER=$R AV_FPS_OUT=$(jq -r .fps_out $J) AV_SPAN=$(jq -r .span $J) AV_DELAY_S=$(jq -r .delay_s $J)
  export AV_PER_CARD=$(jq -r ".$R.per_card" $J) AV_CARDS=$(jq -r ".$R.cards" $J) AV_BATCH=$(jq -r ".$R.batch" $J) AV_CARD_CPU=$(jq -r ".$R.card_cpu" $J)
  [ "$R" = musetalk ] && export AV_MT_GATHER_MS=$(jq -r ".$R.gather_ms // 40" $J) AV_MT_PHASES=$(jq -r ".$R.phases // 1" $J) AV_MT_TRT=$(jq -r ".$R.trt // 0" $J) AV_MT_PIPE2=$(jq -r ".$R.pipe2 // 0" $J)
  export AV_LOGO_POS=$(jq -r .logo.pos $J) AV_LOGO_HEIGHT_1080=$(jq -r .logo.height_1080 $J) AV_LOGO_ALPHA=$(jq -r .logo.alpha $J) AV_LOGO_MARGIN_1080=$(jq -r .logo.margin_1080 $J)
  export AV_AUDIO_LEAD_S=$(jq -r ".$R.audio_lead_s // 0" $J)  # the voice this much before its frames (lip sync on screen)
  export AV_FRAMING=$(jq -r ".framing // \"half_body\"" $J)  # head = head and shoulders only (7 Dec owner)
  [ "$R" = musetalk ] && export AV_MT_HD=$(jq -r ".$R.hd // 0" $J) AV_MT_HD_SCALE=$(jq -r ".$R.hd_scale // 1.25" $J) AV_MT_STAB=$(jq -r ".$R.stab // 0" $J)  # HD head set (7 Dec owner)
  [ "$R" = musetalk ] && export AV_MT_UNET=$(jq -r ".$R.unet // \"\"" $J) AV_MT_LISTEN=$(jq -r ".$R.listen // \"loop\"" $J) AV_MT_LIVE_MOTION="$(jq -c ".$R.live_motion // {}" $J)"  # fine-tuned UNet + calm base (8 Dec owner)
  [ "$R" = musetalk ] && export AV_MT_CHARS="$(jq -c ".$R.characters // {}" $J)"  # published factory teachers (claude/lms-avatar-factory; {} = none, the image as before)
  echo "renderer $R, lessons per card $AV_PER_CARD, cards $AV_CARDS, batch $AV_BATCH, cpu $AV_CARD_CPU, audio lead $AV_AUDIO_LEAD_S s, framing $AV_FRAMING, hd ${AV_MT_HD:-0} x${AV_MT_HD_SCALE:-}, unet ${AV_MT_UNET:-released}, listen ${AV_MT_LISTEN:-loop}" | tee out/deployed_$R.txt
  modal deploy avatar-hybrid/modal_live.py 2>&1 | grep --line-buffered -viE "$F" | grep --line-buffered -E "deployed|rror|Traceback|Created"
  ;;
health)
  # 1. wake the card: one short lesson, not measured (a cold card boots inside it; its first video = the cold start)
  env -u AV_APP_NAME AV_APP_NAME=$DRIVER timeout 900 modal run avatar-hybrid/modal_live.py::card3proof --out out/health/warm_$R --n 1 --secs 12 --rec-s 0 2>&1 \
    | grep --line-buffered -viE "$F" | grep --line-buffered -E "CARD3_SUMMARY|Traceback" | cut -c1-600 || true
  python3 - "$R" <<'PY' || true
import json, sys
try:
    s = json.load(open(f"out/health/warm_{sys.argv[1]}/card3proof.json"))["summary"]
    print(f"WAKE {sys.argv[1]}: first video after {s.get('first_video_s')} s (the cold start a first student would wait), lessons ok {s.get('lessons_ok')}")
except Exception as e:
    print("WAKE: no summary", type(e).__name__)
PY
  # 2. the measured lesson on the warm card
  rc=0
  env -u AV_APP_NAME AV_APP_NAME=$DRIVER timeout 900 modal run avatar-hybrid/modal_live.py::card3proof --out out/health/$R --n 1 --secs 45 --rec-s 20 2>&1 \
    | grep --line-buffered -viE "$F" | grep --line-buffered -E "CARD3_SUMMARY|Traceback" | cut -c1-2500 || rc=$?
  python3 - "$R" <<'PY'
import json, sys
R = sys.argv[1]
try:
    s = json.load(open(f"out/health/{R}/card3proof.json"))["summary"]
except Exception as e:
    print("HEALTH no summary", type(e).__name__); raise SystemExit(1)
fps = min(x or 0 for x in s["viewer_recv_fps"])
good = s["lessons_ok"] == 1 and not s["errors"] and (s.get("renderer") or [None])[0] == R and fps >= 15
print(f"HEALTH {R}: {'ok' if good else 'FAILED'}: renderer {s.get('renderer')}, viewer fps {fps} (min 15), first video {s.get('first_video_s')} s, "
      f"gaps>200ms {s.get('viewer_gaps_over_200ms')} (max {s.get('viewer_gap_max_ms')} ms), card underruns {s.get('underruns_total')}, chunk p95 {s.get('chunk_ms_p95')} ms")
raise SystemExit(0 if good else 1)
PY
  [ $rc = 0 ]
  ;;
warm)
  N=$(jq -r '.warm_cards // 0' $J)
  python3 - "$N" <<'PY'
import sys, modal
n = int(sys.argv[1])
cls = modal.Cls.from_name("avatar-live-body", "TeacherCard")
for c in range(3):
    cls(card=c).update_autoscaler(min_containers=1 if c < n else 0)
print(f"WARM cards kept up: {n} (live.json warm_cards)")
PY
  ;;
*)
  echo "usage: deploy_body.sh deploy|health <renderer> | warm"; exit 2;;
esac

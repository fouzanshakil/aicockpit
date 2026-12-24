#!/usr/bin/env bash
# Takes store-listing screenshots of the smoke-test window on a virtual display.
# Needs Linux with Xvfb, ImageMagick and xdotool. Output: media/screenshots/*.png
set -euo pipefail
out="${1:-media/screenshots}"
mkdir -p "$out"
export DISPLAY=:99
Xvfb :99 -screen 0 1440x900x24 >/dev/null 2>&1 &
xvfb=$!
trap 'kill $xvfb 2>/dev/null || true' EXIT
sleep 2
log=$(mktemp)
AICOCKPIT_SMOKE_SHOTS=1 node test/smoke/run.mjs >"$log" 2>&1 &
run=$!
taken=""
while kill -0 "$run" 2>/dev/null; do
  for shot in $(grep -o '^SHOT [a-z-]*' "$log" | cut -d' ' -f2); do
    case " $taken " in *" $shot "*) continue ;; esac
    xdotool mousemove 1439 899 # away from the rows, so no tooltip is in the picture
    sleep 2
    # Crop the title bar, which names the test window "Extension Development Host".
    import -window root -crop +0+36 +repage "$out/$shot.png"
    echo "captured $shot"
    taken="$taken $shot"
  done
  sleep 0.5
done
cat "$log"
wait "$run"

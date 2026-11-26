#!/usr/bin/env bash
# Two-phone live test over adb: host on one phone, viewer on the other.
#
#   tools/two_phone_test.sh HOST_SERIAL VIEWER_SERIAL [APK]
#
# Needs Metro running for a debug APK (`npm start`); it sets up `adb reverse` itself.
# Installs APK (if given), starts a live on HOST, watches it on VIEWER, samples the stats overlays,
# takes screenshots, stops the live and checks that the viewer reports the end.
# Buttons are found by their text, so it works on any screen size. Don't touch the phones while it runs.
set -euo pipefail

HOST=${1:?host serial (adb devices)}
VIEWER=${2:?viewer serial}
APK=${3:-}
PKG=${PKG:-com.example.nosmaiwebrtcbridge}
ACTIVITY=$PKG/com.example.nosmaiwebrtcbridge.MainActivity
ADB=${ADB:-$(command -v adb || echo "$HOME/Library/Android/sdk/platform-tools/adb")}
OUT=${OUT:-build/two_phone_test}
mkdir -p "$OUT"

adb_() { "$ADB" -s "$1" "${@:2}"; }

dump() { adb_ "$1" shell uiautomator dump /sdcard/nzl_ui.xml >/dev/null 2>&1 && adb_ "$1" shell cat /sdcard/nzl_ui.xml | sed 's/></>\n</g'; }

# Prints "x y" of the centre of the first node whose text/content-desc equals $2 (or starts with it when $3=prefix).
find_node() {
  local pattern="text=\"$2\"" alt="content-desc=\"$2\""
  if [ "${3:-}" = prefix ]; then pattern="text=\"$2"; alt="content-desc=\"$2"; fi
  dump "$1" | grep -F -e "$pattern" -e "$alt" | head -1 |
    sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/' |
    awk 'NF==4 { print int(($1+$3)/2), int(($2+$4)/2) }'
}

# wait_for SERIAL LABEL [TIMEOUT] [tap|look] [prefix]
wait_for() {
  local serial=$1 label=$2 timeout=${3:-20} action=${4:-tap} mode=${5:-exact} xy
  for _ in $(seq "$timeout"); do
    xy=$(find_node "$serial" "$label" "$mode" || true)
    if [ -n "$xy" ]; then
      [ "$action" = tap ] && adb_ "$serial" shell input tap $xy
      echo "  ✓ $serial: $label"
      return 0
    fi
    sleep 1
  done
  echo "  ✗ $serial: '$label' not seen in ${timeout}s"
  adb_ "$serial" exec-out screencap -p > "$OUT/fail_${serial}.png"
  return 1
}

# Waits for a line the example app logged (`[NosmaiWebRTCExample] ...`): robust while video is on screen,
# when uiautomator cannot reach an idle UI.
wait_log() {
  local serial=$1 pattern=$2 timeout=${3:-30}
  for _ in $(seq "$timeout"); do
    if adb_ "$serial" logcat -d -s 'ReactNativeJS:*' | grep -q -- "$pattern"; then
      echo "  ✓ $serial: $pattern"
      return 0
    fi
    sleep 1
  done
  echo "  ✗ $serial: '$pattern' not logged in ${timeout}s"
  adb_ "$serial" exec-out screencap -p > "$OUT/fail_${serial}.png"
  return 1
}

# Taps the bottom action button (Start/Stop Live, Leave) by position: same place on every screen.
tap_bottom_button() {
  local size w h
  size=$(adb_ "$1" shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1); w=${size%x*}; h=${size#*x}
  adb_ "$1" shell input tap $((w / 2)) $((h - h * 162 / 2400))
}

for s in "$HOST" "$VIEWER"; do
  if [ -n "$APK" ]; then echo "Installing on $s"; adb_ "$s" install -r -d "$APK" | tail -1; fi
  adb_ "$s" reverse tcp:8081 tcp:8081 >/dev/null; adb_ "$s" reverse tcp:8787 tcp:8787 >/dev/null
  adb_ "$s" shell svc power stayon usb || true
  adb_ "$s" shell input keyevent KEYCODE_WAKEUP
  adb_ "$s" shell input swipe 540 2000 540 600 200
  adb_ "$s" shell am force-stop $PKG
  adb_ "$s" logcat -c; adb_ "$s" shell am force-stop $PKG
done
sleep 3 # Let the camera service release the camera of the stopped process.
for s in "$HOST" "$VIEWER"; do adb_ "$s" shell am start -n $ACTIVITY >/dev/null; done

echo "1. Host goes live"
wait_for "$HOST" 'Host (Nosmai filters → WebRTC)' 60
wait_for "$HOST" 'Preview ready' 60 look
wait_for "$HOST" 'Start Live' 5
wait_log "$HOST" 'host state=\(waiting\|live\)' 60   # joined the room, waiting for a viewer

echo "2. Viewer watches"
wait_for "$VIEWER" 'Viewer' 60
wait_log "$VIEWER" 'viewer state=live' 60
wait_log "$HOST" 'host state=live' 30
sleep 12
adb_ "$HOST" exec-out screencap -p > "$OUT/host_live.png"
adb_ "$VIEWER" exec-out screencap -p > "$OUT/viewer_live.png"

echo "3. Host stops; viewer must see the end"
for s in "$HOST" "$VIEWER"; do adb_ "$s" logcat -d > "$OUT/logcat_${s}_live.log"; done
adb_ "$VIEWER" logcat -c
tap_bottom_button "$HOST"   # Stop Live
wait_log "$HOST" 'host state=stopped' 20
wait_log "$VIEWER" 'viewer state=stopped endedByHost=true' 30
adb_ "$VIEWER" exec-out screencap -p > "$OUT/viewer_ended.png"

echo "4. Host goes live again (Stop/Start repeat)"
adb_ "$HOST" logcat -c
tap_bottom_button "$HOST"   # Start Live
wait_log "$HOST" 'host state=\(waiting\|live\)' 40
adb_ "$HOST" logcat -c
tap_bottom_button "$HOST"   # Stop Live
wait_log "$HOST" 'host state=stopped' 20

for s in "$HOST" "$VIEWER"; do adb_ "$s" logcat -d > "$OUT/logcat_${s}_end.log"; done
echo; echo "== crashes"; for s in "$HOST" "$VIEWER"; do adb_ "$s" logcat -d -b crash | head -5; done
echo; echo "PASS. Screenshots in $OUT/"

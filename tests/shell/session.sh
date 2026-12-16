#!/usr/bin/env bash
# Inner half of run.sh: starts the services inside the private D-Bus session.
set -uo pipefail
ROOT="$1"
WORK="$2"

# gnome-shell insists on a system bus. An empty one keeps it away from the real GDM and logind.
SYSTEM_BUS="unix:path=$XDG_RUNTIME_DIR/system-bus"
dbus-daemon --session --nofork --address="$SYSTEM_BUS" > "$WORK/system-bus.log" 2>&1 &
SYSTEM_BUS_PID=$!
export DBUS_SYSTEM_BUS_ADDRESS="$SYSTEM_BUS"
sleep 0.3

dconf load /org/gnome/shell/ <<'KEYS'
[/]
enabled-extensions=['soleracapture@soleralinux.org', 'soleracapture-test@soleralinux.org']
disable-user-extensions=false
welcome-dialog-last-shown-version='99'
KEYS

# Its barrier holds the virtual pointer, which starts at that very corner
dconf write /org/gnome/desktop/interface/enable-hot-corners false

pipewire > "$WORK/pipewire.log" 2>&1 &
PIPEWIRE=$!
sleep 0.5
wireplumber > "$WORK/wireplumber.log" 2>&1 &
WIREPLUMBER=$!
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 > "$WORK/shell.log" 2>&1 &
SHELL_PID=$!
trap 'kill "$SHELL_PID" "$WIREPLUMBER" "$PIPEWIRE" "$SYSTEM_BUS_PID" 2>/dev/null; wait' EXIT

for _ in $(seq 60); do
  gdbus call --session -d org.soleralinux.CaptureTest -o /org/soleralinux/CaptureTest \
    -m org.soleralinux.CaptureTest.Eval 'return 1' > /dev/null 2>&1 && break
  sleep 0.5
done
WAYLAND_DISPLAY="$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -name 'wayland-*' ! -name '*.lock' -printf '%f\n' | head -n 1)"
export WAYLAND_DISPLAY

gjs -m "$ROOT/dist/tests/shell.test.js" "$WORK"

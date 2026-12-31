#!/bin/sh
# The desktop of a test session: known colours and windows, no animations.
unset DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR
echo "$DISPLAY" > "$HOME/.display"
xsetroot -solid '#204060'
# Sound goes to the client through a sink of xrdp.
export XDG_RUNTIME_DIR="$HOME/.run"
mkdir -p -m 700 "$XDG_RUNTIME_DIR"
(pipewire & until [ -S "$XDG_RUNTIME_DIR/pipewire-0" ] && pw-cli info 0; do sleep 0.2; done; wireplumber & /usr/libexec/pipewire-module-xrdp/load_pw_modules.sh) >"$HOME/.sound.log" 2>&1 &
xterm -geometry 80x24+20+20 -fa 'DejaVu Sans Mono' -fs 11 &
exec dbus-launch --exit-with-session openbox

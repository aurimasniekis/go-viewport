#!/bin/sh
# The desktop of a test session: known colours and windows, no animations.
unset DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR
echo "$DISPLAY" > "$HOME/.display"
xsetroot -solid '#204060'
xterm -geometry 80x24+20+20 -fa 'DejaVu Sans Mono' -fs 11 &
exec dbus-launch --exit-with-session openbox

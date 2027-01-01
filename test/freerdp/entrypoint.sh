#!/bin/sh
set -e
export DISPLAY=:1
Xvfb :1 -screen 0 1280x800x24 +extension XTEST +extension DAMAGE &
sleep 1
xsetroot -solid '#204060'
openbox &
xterm -geometry 80x24+20+20 -fa 'DejaVu Sans Mono' -fs 11 &
printf 'tester:::%s:::\n' "$(winpr-hash3 -u tester -p Test-1234 | tr -d '\r\n')" > /etc/viewport.sam
[ -z "$AVC420" ] || export LD_PRELOAD=/avc420.so
exec freerdp-shadow-cli3 /port:3389 /sec:nla /sam-file:/etc/viewport.sam

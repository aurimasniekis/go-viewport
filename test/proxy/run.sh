#!/bin/sh
# The browser tests of a real desktop through every address of compose.yaml, at
# the same time and each as another person of the machine.
set -eu
cd "$(dirname "$0")"
# New servers each time: the first test meets a certificate nobody trusts yet.
docker compose up -d --build --force-recreate --renew-anon-volumes --wait >/dev/null 2>&1
cd ../../web
out=$(mktemp -d)
i=0
for at in direct=http://localhost:18101 caddy=https://localhost:18102 nginx=http://localhost:18103 traefik=http://localhost:18104; do
  name=${at%%=*}
  user=tester; [ $i = 0 ] || user=tester$i
  (
    if VIEWPORT_TEST_URL=${at#*=} VIEWPORT_TEST_CONTAINER=viewport-proxy-xrdp VIEWPORT_TEST_MACHINE=viewport-proxy-xrdp VIEWPORT_TEST_PORT=3389 VIEWPORT_TEST_USER=$user \
      pnpm exec playwright test desktop --project=desktop --reporter=list --output="$out/$name" >"$out/$name.log" 2>&1
    then echo "ok   $name"; else echo "FAIL $name, see $out/$name.log"; touch "$out/failed"; fi
  ) &
  i=$((i + 1))
done
wait
grep -h "passed" "$out"/*.log || true
[ ! -e "$out/failed" ]

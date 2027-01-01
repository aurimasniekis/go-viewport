# A second RDP server for tests: FreeRDP's shadow server with network level
# authentication and the graphics pipeline. Never publish its port beyond the
# machine that runs the tests.
FROM debian:trixie-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev freerdp3-dev
COPY avc420.c /
RUN gcc -shared -fPIC -Wall -I/usr/include/freerdp3 -I/usr/include/winpr3 -o /avc420.so /avc420.c

FROM debian:trixie-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      freerdp3-shadow-x11 winpr3-utils xvfb openbox xterm xclip xdotool x11-xserver-utils dbus-x11 procps fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /avc420.so /avc420.so
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
EXPOSE 3389
CMD ["/entrypoint.sh"]

# A second RDP server for tests: FreeRDP's shadow server with network level
# authentication and the graphics pipeline. Never publish its port beyond the
# machine that runs the tests.
FROM debian:trixie-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      freerdp3-shadow-x11 winpr3-utils xvfb openbox xterm xclip xdotool x11-xserver-utils dbus-x11 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
EXPOSE 3389
CMD ["/entrypoint.sh"]

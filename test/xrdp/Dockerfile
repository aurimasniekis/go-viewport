# An RDP server for tests: a small desktop behind xrdp, with TLS and the users
# "tester" to "tester6". Never publish its port beyond the machine that runs the tests.
FROM debian:trixie-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xrdp xorgxrdp xserver-xorg-core openbox pcmanfm xterm xclip xdotool x11-utils x11-apps x11-xserver-utils imagemagick dbus-x11 procps fuse3 mousepad fonts-dejavu-core pipewire pipewire-bin wireplumber pipewire-module-xrdp \
 && rm -rf /var/lib/apt/lists/*
# One for each browser: a person has one desktop.
RUN for u in tester tester1 tester2 tester3 tester4 tester5 tester6; do useradd -m -s /bin/bash $u && echo "$u:Test-1234" | chpasswd; done
COPY session.sh /etc/xrdp/startwm.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /etc/xrdp/startwm.sh /entrypoint.sh \
 && sed -i 's/^security_layer=.*/security_layer=tls/; s/^#\?ssl_protocols=.*/ssl_protocols=TLSv1.2, TLSv1.3/' /etc/xrdp/xrdp.ini \
 && sed -i 's/^FuseMountName=.*/FuseMountName=thinclient_drives/' /etc/xrdp/sesman.ini \
 && printf 'allowed_users=anybody\nneeds_root_rights=no\n' > /etc/X11/Xwrapper.config
EXPOSE 3389
CMD ["/entrypoint.sh"]

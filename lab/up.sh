#!/bin/bash
# Test server for the integration tests: OpenSSH + a chosen tmux. Usage: lab/up.sh [tmux version]
cd "$(dirname "$0")"; V=${1:-3.6}
podman image exists linehouse-lab || podman build -q -t linehouse-lab .
[ -f key ] || ssh-keygen -q -t ed25519 -N '' -f key
[ -f keyenc ] || ssh-keygen -q -t ed25519 -N 'open sesame' -f keyenc
podman rm -f -t 1 linehouse-lab >/dev/null 2>&1
podman run -d --init --name linehouse-lab -p 127.0.0.1:2231:22 linehouse-lab >/dev/null
podman cp key.pub linehouse-lab:/root/k; podman cp keyenc.pub linehouse-lab:/root/k2
podman exec linehouse-lab sh -c "useradd -m -s /bin/bash tess; echo tess:tess-password | chpasswd
for h in /root /home/tess; do mkdir -p \$h/.ssh; cat /root/k /root/k2 > \$h/.ssh/authorized_keys; chmod 700 \$h/.ssh; chmod 600 \$h/.ssh/authorized_keys; done; chown -R tess:tess /home/tess; chown -R root:root /root/.ssh
ln -sf /opt/tmux-$V/bin/tmux /usr/local/bin/tmux; echo 'MaxSessions 50' >> /etc/ssh/sshd_config; echo 'LC_ALL=C.UTF-8' >> /etc/environment; /usr/sbin/sshd"

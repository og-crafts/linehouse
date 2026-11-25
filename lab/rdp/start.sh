#!/bin/sh
# A desktop with one xterm, shared over RDP with network level authentication. user tess / tess-password
Xvfb :5 -screen 0 1024x768x24 & sleep 1
export DISPLAY=:5; xterm -geometry 100x40 -e sh -c 'cat > /tmp/typed' &
echo "tess:::$(winpr-hash -u tess -p tess-password 2>/dev/null):::" > /tmp/sam
cat /tmp/sam; exec freerdp-shadow-cli /port:3390 /sam-file:/tmp/sam /sec:${SEC:-nla} +may-interact +may-view

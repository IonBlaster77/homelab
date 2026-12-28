# Network test image for temporary test pods, instead of nicolaka/netshoot
# (outdated packages, over a thousand fixable Critical/High findings).
# Alpine's own packages only, so a rebuild picks up every fix.
#
# As a normal user: curl, dig, nc, iperf3, openssl, ss, ip, ping, httpd (busybox).
# Need root plus NET_RAW: tcpdump, traceroute. Listener: `httpd -f -p 8080 -h DIR`
# or `iperf3 -s`.
ARG BASE
FROM ${BASE}
RUN apk upgrade --no-cache && \
    apk add --no-cache bind-tools busybox-extras curl iperf3 iproute2 iputils \
      netcat-openbsd openssl tcpdump traceroute
# Every tool starts, as the user the image runs as
USER 1000:1000
RUN set -eu; curl --version | head -1; dig -v 2>&1; iperf3 --version | head -1; \
    tcpdump --version 2>&1 | head -1; openssl version; ss -V; ip -V; ping -V; \
    command -v nc httpd traceroute; \
    mkdir /tmp/w; echo ok > /tmp/w/index.html; httpd -p 127.0.0.1:8080 -h /tmp/w; \
    [ "$(curl -fsS http://127.0.0.1:8080/)" = ok ]; nc -z -w 2 127.0.0.1 8080; \
    iperf3 -s -1 -D; sleep 1; iperf3 -c 127.0.0.1 -t 1 | grep -q receiver; \
    rm -r /tmp/w; echo "all tools work"
CMD ["sleep", "3600"]

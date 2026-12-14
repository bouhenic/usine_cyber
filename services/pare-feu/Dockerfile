# Pare-feu central : routeur entre les six zones, filtrage nftables généré depuis une politique JSON,
# journal des refus (ulogd2) et console web d'administration (port 8444).
FROM debian:bookworm-slim
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      nftables ulogd2 iproute2 iputils-ping tcpdump procps python3 \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s "$(dirname "$(find /usr/lib -name ulogd_inppkt_NFLOG.so | head -1)")" /usr/lib/ulogd-plugins
COPY services/pare-feu/politique-reference.json services/pare-feu/ulogd.conf /etc/pare-feu/
COPY services/pare-feu/politique.py services/pare-feu/console.py /opt/pare-feu/
COPY services/pare-feu/console/ /opt/pare-feu/console/
COPY services/pare-feu/demarrer.sh /usr/local/sbin/demarrer-pare-feu
COPY services/pare-feu/fw /usr/local/sbin/fw
RUN chmod 755 /usr/local/sbin/demarrer-pare-feu /usr/local/sbin/fw
VOLUME /var/lib/pare-feu
CMD ["/usr/local/sbin/demarrer-pare-feu"]

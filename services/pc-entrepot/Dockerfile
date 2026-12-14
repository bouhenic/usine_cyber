# PC de l'entrepôt (zone 50 · IoT) : poste Linux de la logistique, terminal web (ttyd)
# Même binaire ttyd que le poste d'ingénierie (version et empreintes SHA-256 épinglées).
FROM debian:bookworm-slim
ARG TARGETARCH
ARG TTYD_VERSION=1.7.7
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      mosquitto-clients nmap tshark tcpdump jq python3 iproute2 iputils-ping netcat-openbsd \
      curl nano less ca-certificates libcap2-bin \
    && case "$TARGETARCH" in \
         arm64) A=aarch64; SUM=b38acadd89d1d396a0f5649aa52c539edbad07f4bc7348b27b4f4b7219dd4165 ;; \
         amd64) A=x86_64;  SUM=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55 ;; \
         *) echo "architecture non prise en charge : $TARGETARCH" >&2; exit 1 ;; \
       esac \
    && curl -fsSL -o /usr/local/bin/ttyd "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.${A}" \
    && echo "${SUM}  /usr/local/bin/ttyd" | sha256sum -c - \
    && chmod 755 /usr/local/bin/ttyd \
    && setcap cap_net_raw,cap_net_admin+eip /usr/bin/dumpcap \
    && setcap cap_net_raw,cap_net_admin,cap_net_bind_service+eip /usr/bin/nmap \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -s /bin/bash logistique
COPY services/pc-entrepot/bienvenue.sh /etc/profile.d/bienvenue.sh
# nmap utilise les capacités réseau accordées au binaire (scans SYN / UDP sans root)
ENV NMAP_PRIVILEGED=1
USER logistique
WORKDIR /home/logistique
EXPOSE 7682
CMD ["ttyd", "-W", "-p", "7682", "-t", "titleFixed=PC de l'entrepôt", "bash", "-l"]

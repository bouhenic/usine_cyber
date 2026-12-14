# Portail de régie : seul conteneur qui publie des ports sur l'hôte. Une seule interface (réseau
# « regie »), donc aucun choix d'adresse laissé au moteur Docker : chaque port est relayé tel quel
# vers l'interface regie du pare-feu, qui traduit, filtre et compte (règles R01-R07, console).
FROM debian:bookworm-slim
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends socat \
    && rm -rf /var/lib/apt/lists/*
COPY services/portail-regie/relayer.sh /usr/local/bin/relayer
RUN chmod 755 /usr/local/bin/relayer
USER 65534
CMD ["/usr/local/bin/relayer"]

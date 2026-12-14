#!/bin/bash
# Relaie chaque port publié vers le même port du pare-feu (interface regie).
set -u
CIBLE=${CIBLE:-172.30.77.2}
PORTS=${PORTS:-8080 8081 1502 7681 7682 7683 8090 8444}
for p in $PORTS; do
  socat TCP-LISTEN:"$p",fork,reuseaddr,backlog=64 TCP:"$CIBLE":"$p",connect-timeout=5 &
done
echo "portail de régie : ports $PORTS -> $CIBLE (pare-feu)"
wait -n          # un relais qui s'arrête fait redémarrer le conteneur
echo "un relais s'est arrêté" >&2
exit 1

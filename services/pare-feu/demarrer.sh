#!/bin/bash
# Démarrage du pare-feu : nomme les interfaces par zone, prend l'adresse .1 de chaque zone,
# applique la politique (JSON -> nftables), lance la console web, puis affiche le journal des refus.
set -euo pipefail
RUN=/run/pare-feu
mkdir -p "$RUN"

declare -A NOM=( [10]=z10-bureau [20]=z20-dmz [30]=z30-supervision [40]=z40-production [50]=z50-iot [99]=z99-admin )
declare -A VAR=( [10]=IF_BUREAU [20]=IF_DMZ [30]=IF_SUPERVISION [40]=IF_PRODUCTION [50]=IF_IOT [99]=IF_ADMIN )

: > "$RUN/interfaces.nft"
for dev in $(ls /sys/class/net); do
  [ "$dev" = lo ] && continue
  ip4=$(ip -o -4 addr show dev "$dev" | awk '{print $4}' | head -1)
  [ -z "$ip4" ] && continue
  if [[ $ip4 == 10.77.* ]]; then
    z=$(cut -d. -f3 <<<"$ip4"); new=${NOM[$z]:-z$z}
  else
    z=regie; new=regie
  fi
  if [ "$dev" != "$new" ]; then
    ip link set "$dev" down; ip link set "$dev" name "$new"; ip link set "$new" up
  fi
  if [ "$z" != regie ]; then
    ip addr add "10.77.$z.1/24" dev "$new" 2>/dev/null || true      # passerelle de la zone
    echo "define ${VAR[$z]} = \"$new\"" >> "$RUN/interfaces.nft"
    echo "zone $z : $new  ${ip4%/*} + 10.77.$z.1"
  else
    echo "define IF_REGIE = \"regie\"" >> "$RUN/interfaces.nft"
    echo "régie (hôte) : regie  ${ip4%/*}"
  fi
done
# Zones absentes de ce déploiement : nom factice, les règles restent valides
for z in 10 20 30 40 50 99; do
  grep -q "${VAR[$z]} " "$RUN/interfaces.nft" || echo "define ${VAR[$z]} = \"absente-z$z\"" >> "$RUN/interfaces.nft"
done
grep -q "IF_REGIE" "$RUN/interfaces.nft" || echo 'define IF_REGIE = "absente-regie"' >> "$RUN/interfaces.nft"

# Seule route par défaut : vers l'hôte (aucune zone n'en hérite, le forward refuse les sorties)
[ -n "${REGIE_GW:-}" ] && ip route replace default via "$REGIE_GW" dev regie

touch "$RUN/journal.log"
ulogd -d -c /etc/pare-feu/ulogd.conf
# Politique persistée dans /var/lib/pare-feu (volume) ou politique de référence au premier démarrage
python3 /opt/pare-feu/politique.py initialiser
python3 -u /opt/pare-feu/console.py &
exec tail -n0 -F "$RUN/journal.log"

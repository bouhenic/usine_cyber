# Usine virtuelle cyber

Usine d'embouteillage virtuelle (cahier des charges V1.1) : la scène 3D Three.js affiche l'état réel lu
en **Modbus TCP**, dans six zones réseau séparées par un **pare-feu central**.

```
           zone 10 Bureautique         zone 20 DMZ                     zone 30 Supervision
           PC bureautique .10          consultation .10  relais MQTT .20   supervision .10  poste .20
                   │                        │      ▲   ▲                │      │
                   └──────────┬─────────────┴─F06──┘   └──────F04───────┘      │
                              │                                                │
     hôte (régie) ──▶  PARE-FEU 10.77.<zone>.1  (seul routeur, refus par défaut, refus journalisés)
                              │                                                │
                   ┌──────────┴──────────F05───────────────┐                   │ F03 Modbus
           zone 50 IoT                                      │           zone 40 Production
           ChirpStack .10 ── broker privé .11 ◀─F07─ passerelle .20         automate .10 ◀─F13─ procédé .20
           PC de l'entrepôt .40
```

## Démarrer

Prérequis : Docker **28 ou plus récent** avec Compose (OrbStack, Docker Desktop ou Docker Engine).
Vérifier avec `docker version`.

```bash
docker compose down              # obligatoire si une version précédente tourne : les réseaux ont changé
docker compose up -d --build
```

Tous les accès depuis le Mac passent par le pare-feu. Le seul conteneur à publier des ports est
`portail-regie` (172.30.77.3, une seule interface) : il relaie chaque port vers l'interface regie du
pare-feu (172.30.77.2), qui applique les règles R01 à R07, puis traduit, filtre et compte.

> Pourquoi un relais ? Un conteneur branché sur plusieurs réseaux laisse le moteur choisir l'adresse
> vers laquelle relayer ses ports publiés. OrbStack ne respecte pas `gw_priority` et pouvait viser
> une interface de zone, injoignable depuis l'hôte (`inhibit_ipv4`). Avec une seule interface, ce
> choix n'existe plus. Dans les journaux du pare-feu, un accès de la régie a pour source 172.30.77.3.

| Accès | Adresse | Rôle |
|---|---|---|
| IHM opérateur | http://127.0.0.1:8080/ | lecture et commandes |
| IHM consultation | http://127.0.0.1:8080/consultation | lecture seule, commandes refusées côté serveur |
| Consultation DMZ | http://127.0.0.1:8081 | serveur de la zone 20 : lecture seule, alimenté par le relais MQTT, sans accès à l'automate |
| Automate (Modbus) | 127.0.0.1:1502, Unit ID 1 | client externe du TP 2 (mbpoll, pymodbus, Wireshark) |
| **Visite 3D** | http://127.0.0.1:8080/visite | déplacement dans l'usine à la première personne |
| Journal des accès | http://127.0.0.1:8080/acces | centrale de contrôle d'accès des portes de la visite |
| Poste d'ingénierie | http://127.0.0.1:7681 | zone 30 (10.77.30.20) : terminal web (`mbcli`, `tshark`) — aussi ouvert depuis les écrans de la visite |
| **Console du pare-feu** | http://127.0.0.1:8444 | administration web : politique, objets, journaux, test de flux, historique (aussi sur l'écran du local technique) |
| PC bureautique | http://127.0.0.1:7683 | zone 10 (10.77.10.10) : point de départ des scénarios ATT-01 et ATT-02 |
| PC de l'entrepôt | http://127.0.0.1:7682 | poste Linux en zone 50 (`mosquitto_sub`, `nmap`, `tshark`) — écran du bureau de l'entrepôt |
| ChirpStack | http://127.0.0.1:8090 | serveur réseau LoRaWAN, compte d'usine `admin` / `admin` (pupitre 3 de la salle de contrôle) |

```bash
docker compose logs -f automate     # écritures Modbus, refus, pertes E/S, chien de garde (JSON)
docker compose down                 # arrêt
```

## Zones et pare-feu (§3, §6, §7)

| Zone | Réseau | Hôtes |
|---|---|---|
| 10 Bureautique | 10.77.10.0/24 | `pc-bureau` .10 |
| 20 DMZ | 10.77.20.0/24 | `consultation` .10, `relais-mqtt` .20 |
| 30 Supervision | 10.77.30.0/24 | `supervision` .10, `poste-ingenierie` .20 |
| 40 Production | 10.77.40.0/24 | `automate` .10, `procede` .20 |
| 50 IoT | 10.77.50.0/24 | `chirpstack` .10, `mosquitto` .11, `lorawan-emulateur` .20, `pc-entrepot` .40 |
| 99 Administration | 10.77.99.0/24 | réservée (pilotage, collecte, DNS/NTP : lots suivants) |

**Principe Docker.** Chaque zone est un bridge sans adresse côté hôte (`inhibit_ipv4`). Le conteneur
`pare-feu` est branché sur les six zones et porte l'adresse **.1** de chacune : c'est la passerelle
par défaut de tous les conteneurs, donc le seul chemin entre deux zones. Les conteneurs métier n'ont
qu'une interface et aucun droit réseau. Le trafic **interne** à une zone (F02, F06, F07, F13) ne
traverse pas le pare-feu, comme le prévoit le cahier des charges.

**Politique.** La source de vérité est une politique JSON (objets réseau, services, règles ordonnées),
`services/pare-feu/politique-reference.json`. Le pare-feu en génère le jeu nftables, le fait vérifier
par `nft -c`, puis le charge d'un bloc. Des règles système fixes encadrent la politique : suivi d'état,
anti-usurpation par zone, accès de la régie, et refus finaux **journalisés** avec leur catégorie
(`IT/IoT->OT`, `DMZ->OT`, `sortie`, `gestion`, `interzone`).

**Écart assumé.** Les ports réels sont 8080 (HTTP) et 1883 (MQTT) au lieu de 443 et 8883 : TLS et
comptes MQTT arrivent avec SEC-07. Il suffit alors de modifier les objets de service `web_app` et `mqtt`.

### Console d'administration — http://127.0.0.1:8444

| Compte | Mot de passe (compose.yaml) | Droits |
|---|---|---|
| `auditeur` | `audit` | lecture : tableau de bord, politique, objets, journaux, historique ; vérification de flux |
| `defenseur` | `defense` | + édition du brouillon, application, changement de profil, restauration d'une version |
| `enseignant` | `enseignant-a-changer` | + retour à la politique de référence |

Les mots de passe se changent dans `compose.yaml` (`FW_MDP_*`). Ceux du dépôt sont connus de tous
les élèves : c'est un point d'audit volontaire.

| Rubrique | Contenu |
|---|---|
| Tableau de bord | profil actif, interfaces par zone, refus les plus fréquents |
| Journaux | refus et règles « journaliser », filtrables, actualisation automatique |
| Filtrage | règles ordonnées avec compteurs (nouvelles connexions) ; activer, monter, dupliquer, modifier ; règles système en gris |
| Objets réseau | hôtes, réseaux, groupes, services ; renommage propagé, suppression bloquée si l'objet est utilisé |
| Traduction (régie) | ports publiés R01 à R07 et leur cible |
| Profils | `protege` (matrice seule) ou `permissif` (règles P1 et P2 volontairement trop larges, ATT-02 et ATT-04) |
| Vérifier un flux | simulation : quelle règle décide pour source, destination, protocole et port, sur la politique en vigueur ou sur le brouillon |
| Configuration générée | le nftables réellement chargé, ou celui du brouillon |
| Historique et audit | versions appliquées (rechargeables dans le brouillon) et actions des comptes |

Les modifications vont d'abord dans un **brouillon**. Il faut ensuite cliquer sur « Vérifier » puis
« Appliquer » : une version est alors créée. La politique, le brouillon et l'historique sont conservés
dans le volume `pare-feu-data`. La commande `docker compose down -v` les efface et ramène la politique
de référence.

En ligne de commande :

```bash
docker compose exec pare-feu fw etat               # interfaces, profil, règles utilisées
docker compose exec pare-feu fw journal 20         # derniers refus : IN=z10-bureau OUT=z40-production SRC=… DPT=502
docker compose logs -f pare-feu                    # refus et actions de la console en direct
docker compose exec pare-feu fw profil permissif   # ou protege
docker compose exec pare-feu fw generer            # nftables généré depuis la politique en vigueur
docker compose exec pare-feu fw reinitialiser      # retour à la politique de référence
```

## Ce que montre la scène 3D

La ligne de conditionnement avance d'un pas à chaque bouteille comptée par l'automate (IR 4-5) :
cuve de stockage S0 (livrée par camion-citerne, raccord de dépotage) → pompe de gavage → V1 → cuve A → P1 → cuve B ;
palette de bouteilles vides arrivée du quai de réception → dépalettiseur (couche de 25) → table d'accumulation → bras robotisé d'alimentation (une bouteille à la fois) → remplissage (via V2) → bouchage → étiquetage → bras robotisé 6 axes qui pose chaque bouteille
dans sa case de la caisse (caisses vides fournies par un magasin) → robot portique de palettisation (12 caisses par palette) →
convoyeur à palettes et porte rapide vers l'entrepôt ; un distributeur pousse alors une palette vide.
Les palettes de bouteilles vidées sont reprises par un AGV à fourches et rangées en réserve (2 piles de 4).
Le nombre de caisses et de palettes est recalculé à partir du compteur réel ; seul le remplissage
progressif de la bouteille sous la buse est interpolé. Données périmées = scène figée et grisée.

Pour repositionner la vue depuis la console du navigateur :
`usineVue.camera.position.set(22, 9, 6); usineVue.controls.target.set(14.5, 1.2, -4)` (cellule de palettisation).

## Visite 3D à la première personne (`/visite`)

Choisir un profil, puis **Z Q S D / W A S D** + souris, **Maj** pour courir, **E** pour interagir, **Échap** pour la pause.

| Pièce | Accès (lecteur de badge) | Contenu |
|---|---|---|
| Hall d'accueil | libre | accueil, salon, signalétique |
| Atelier de production | multi-technologie : opérateur, technicien, magasinier | cuves, pompe, ligne, robot de palettisation |
| Salle de contrôle | DESFire : opérateur | 3 pupitres à 2 écrans, mur de vidéosurveillance, vitrage sur l'atelier |
| Local technique | 125 kHz : technicien | armoire automate, baie réseau, onduleur, poste de maintenance |
| Entrepôt | 125 kHz : magasinier, technicien | palettes filmées, racks, quais d'expédition |

Le profil **Enseignant** ouvre toutes les portes. Chaque passage (accès, refus, bouton de sortie) est décidé et
journalisé par la centrale de la supervision : `/acces`, et les refus remontent aussi dans le journal de l'IHM.

**Écrans** : visez un écran et appuyez sur **E** pour ouvrir l'application en plein panneau. Les applications se
configurent dans `services/supervision/static/visite/ecrans.json` (IHM, journal des accès, terminal, URL libres) ;
le mur d'images affiche les 4 caméras de vidéosurveillance en direct, **E** passe en plein écran, ← → change de caméra.

**Décor réaliste** : les textures et l'éclairage HDRI CC0 de Poly Haven se téléchargent une fois :

```bash
python3 scripts/telecharger_assets.py          # ≈ 60 Mo en 1k
docker compose up -d --build supervision
```

Sans ce téléchargement, la visite utilise des textures générées par le code.

## Contrat Modbus de l'automate (§9)

| Table | Offset | Donnée | Fonctions |
|---|---|---|---|
| Coils | 0 / 1 / 2 / 3 | pompe, vanne d'entrée, vanne de sortie, convoyeur (demandes) | FC01, FC05, FC15 |
| DI | 0..3 | états réels | FC02 |
| DI | 4 / 5 / 6 / 7 | niveau haut B, niveau bas A, défaut actif, arrêt d'urgence | FC02 |
| IR | 0 / 1 | niveaux A / B (0..1000 = 0..100,0 %) | FC04 |
| IR | 2 / 3 | température (INT16, 1/10 °C) / débit (1/10 L/min) | FC04 |
| IR | 4-5 | bouteilles (UINT32, mot fort puis faible) | FC04 |
| IR | 6 / 7 | alarmes (masque) / état du cycle | FC04 |
| HR | 0 / 1 / 2 | mode (0 arrêt, 1 auto, 2 manuel) / consigne B (50..950) / présence | FC03, FC06, FC16 |

Alarmes IR 6 : bit 0 niveau haut B · bit 1 niveau bas A · bit 2 perte E/S · bit 3 perte de présence ·
bit 4 défaut pompe · bit 5 commande ignorée. État IR 7 : 0 arrêt · 1 auto · 2 manuel · 3 repli · 4 défaut E/S.

Exemples avec `mbpoll` (adresses en base 0 avec `-0`) :

```bash
mbpoll -m tcp -p 1502 -a 1 -0 -t 3 -r 0 -c 8 127.0.0.1     # IR 0..7
mbpoll -m tcp -p 1502 -a 1 -0 -t 4 -r 0 127.0.0.1 2        # HR 0 = 2 (manuel)
mbpoll -m tcp -p 1502 -a 1 -0 -t 0 -r 1 127.0.0.1 1        # coil 1 = 1 (vanne d'entrée)
```

En manuel sans supervision, l'automate se replie après 5 s : pour piloter seul, écrivez HR 2
chaque seconde avec une valeur qui change.

## Chaîne LoRaWAN de l'entrepôt (zone 50 · IoT, 10.77.50.0/24)

```
capteurs émulés ──radio──▶ passerelle émulée ──UDP 1700──▶ Gateway Bridge ──MQTT (F07)──▶ ChirpStack ──MQTT (F05)──▶ relais DMZ ──▶ supervision
 OTAA, AES-128            Semtech packet forwarder        10.77.50.15      broker privé .11   10.77.50.10    10.77.20.20     et consultation
                  (lorawan-emulateur 10.77.50.20)
```

| Élément | Adresse | Rôle |
|---|---|---|
| `lorawan-emulateur` | 10.77.50.20 | passerelle `a84041ffff000001` + 2 capteurs classe A ; vraies trames LoRaWAN 1.0.3 (Join-Request signé, uplinks chiffrés) |
| `gateway-bridge` | 10.77.50.15 UDP 1700 | convertit le protocole Semtech UDP en MQTT `eu868/gateway/…` |
| `chirpstack` | 10.77.50.10:8080 (hôte 8090) | serveur réseau et applicatif : join, MIC, déchiffrement, décodeur JS |
| `mosquitto` | 10.77.50.11:1883 | broker **privé** des passerelles (trames radio chiffrées), **anonyme** dans cette tranche |
| `relais-mqtt` | 10.77.20.20:1883 (DMZ) | reçoit les mesures décodées (F05) et la télémétrie OT (F04) ; lu par la consultation (F06) |
| `postgres`, `redis` | .12, .13 | bases de ChirpStack |
| `pc-entrepot` | 10.77.50.40 | poste de la logistique : point de départ du scénario LoRaWAN |
| `lorawan-provision` | .14 | exécution unique : crée passerelle, profil, application `entrepot`, capteurs et clés (gRPC) |

Le référentiel unique est `services/lorawan/devices.json` (EUI, AppKey, lieux) : l'émulateur et le
provisionnement le lisent tous les deux. Charge utile FPort 10, 6 octets :
`01 | T (INT16, 1/10 °C) | HR % | porte 0/1 | batterie %` — ex. `01 00 EB 37 01 5A` = 23,5 °C, 55 %, porte ouverte, 90 %.

```bash
docker compose logs -f lorawan-emulateur    # trames radio, join, mesures en clair (JSON)
docker compose exec relais-mqtt mosquitto_sub -h 127.0.0.1 -t '#' -v
```

Le second abonnement montre le contenu du relais : mesures LoRaWAN décodées et télémétrie de
l'usine, sans authentification. Depuis le PC de l'entrepôt, ce relais est refusé en profil protégé
et ouvert en profil permissif (règle P2, scénario ATT-04). Les faiblesses volontaires de cette tranche (broker anonyme,
compte `admin/admin`, AppKey en clair dans le dépôt, clé d'API absente) sont des points d'entrée de TP.

Au premier démarrage, ChirpStack migre sa base (≈ 20 s) ; `lorawan-provision` attend puis se termine,
et l'émulateur démarre ensuite. Les capteurs rejoignent le réseau en OTAA, puis émettent toutes les 30 s.
Dans la visite, les deux capteurs et la passerelle sont dans l'entrepôt (ondes radio à chaque uplink).

## Recette

```bash
pip install aiohttp            # pour REC-09 uniquement
python3 tests/recette.py       # REC-03/04/09, accès, IoT, REC-11 (matrice depuis chaque zone), REC-12, REC-05
python3 tests/recette.py --tests 11,12,console   # zones, pare-feu et console seulement
```

## Pannes à injecter (enseignant)

Le procédé expose un registre réservé : HR 0 de 10.77.40.20 (bit 0 pompe bloquée, bit 1 mesure de
niveau B figée). Il n'est pas publié sur l'hôte :

```bash
docker compose exec automate python -c "import asyncio,sys; sys.path.insert(0,'common'); \
from modbus import ModbusClient; asyncio.run(ModbusClient('10.77.40.20').write_register(0, 1))"
```

`docker compose stop automate` simule la perte de l'automate : la scène passe en « données périmées ».

## Ce que cette tranche ne fait pas encore

- Zone 99 peuplée (pilotage enseignant, collecte des journaux, DNS/NTP) et IDS Suricata sur miroir.
- TLS (443, 8883), comptes et ACL MQTT, mot de passe ChirpStack (SEC-07) ; horodatage UTC des journaux (SEC-06).
- Automate OpenPLC : remplacé ici par un automate Python qui respecte le même contrat §9 ;
  la bascule vers OpenPLC est l'objet du point 5 du lot 0.
- Attaquant et scénarios ATT (lot 4) ; comptes MQTT et ACL du broker (SEC-07).

## Arborescence

```
common/modbus.py                 serveur et client Modbus TCP (FC01-06, 15, 16) en asyncio pur
services/procede/procede.py      modèle physique et table d'E/S
services/automate/automate.py    programme : modes, interverrouillages, chien de garde, perte E/S
services/supervision/            IHM aiohttp + static/ (Three.js r187 local, sans Internet)
services/supervision/static/visite/   visite 3D : batiment.js, visite.js, textures.js, ecrans.json
services/pare-feu/               politique-reference.json, politique.py (JSON -> nftables), console.py + console/ (web), fw, ulogd
services/pc-bureau/              poste Linux de la zone 10 (ttyd, mbcli, nmap)
services/poste-ingenierie/       terminal web ttyd + mbcli
services/pc-entrepot/            poste Linux de la zone 50 (ttyd + mosquitto-clients, nmap, tshark)
services/lorawan/                émulateur LoRaWAN, provisionnement gRPC, devices.json, configs ChirpStack
scripts/telecharger_assets.py    textures, HDRI et modèles CC0 Poly Haven
tests/recette.py                 tests de recette de la tranche
```

Three.js est distribué sous licence MIT (`static/vendor/LICENSE-three.txt`).

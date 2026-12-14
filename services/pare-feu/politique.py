"""
Moteur de politique du pare-feu : politique JSON (objets + règles ordonnées) -> jeu de règles nftables.

La politique est la seule source de vérité ; le fichier nftables est généré, vérifié par
« nft -c » puis appliqué d'un bloc. Les règles « système » (suivi d'état, anti-usurpation,
accès régie, refus finaux journalisés) sont fixes : elles encadrent les règles éditables.

Utilisation en ligne de commande (dans le conteneur) :
    python3 politique.py appliquer            # applique la politique en vigueur
    python3 politique.py profil permissif     # change de profil et réapplique
    python3 politique.py generer              # affiche le nftables généré
"""
import ipaddress
import json
import os
import re
import shutil
import subprocess
import sys
import time

ETC = os.environ.get("PF_ETC", "/etc/pare-feu")
LIB = os.environ.get("PF_LIB", "/var/lib/pare-feu")
RUN = os.environ.get("PF_RUN", "/run/pare-feu")
CONSOLE_PORT = int(os.environ.get("CONSOLE_PORT", "8444"))
PROFILS = ("protege", "permissif")
ACTIONS = ("passer", "bloquer", "rejeter")

ZONES = {"10": "Bureautique", "20": "DMZ", "30": "Supervision", "40": "Production", "50": "IoT", "99": "Administration"}
IFVAR = {"10": "IF_BUREAU", "20": "IF_DMZ", "30": "IF_SUPERVISION", "40": "IF_PRODUCTION", "50": "IF_IOT", "99": "IF_ADMIN"}

# Accès depuis l'hôte : ports publiés par portail-regie, relayés vers l'interface regie, traduits ici
REGIE = [
    ("R01", 8080, "10.77.30.10", 8080, "IHM supervision"),
    ("R02", 8081, "10.77.20.10", 8080, "Consultation DMZ"),
    ("R03", 1502, "10.77.40.10", 502, "Automate (TP Modbus)"),
    ("R04", 7681, "10.77.30.20", 7681, "Poste d'ingénierie"),
    ("R05", 7682, "10.77.50.40", 7682, "PC de l'entrepôt"),
    ("R06", 7683, "10.77.10.10", 7683, "PC bureautique"),
    ("R07", 8090, "10.77.50.10", 8080, "ChirpStack"),
]

# Règles système affichées dans la console (identifiant -> description)
SYSTEME = {
    "SYS-ETAT": "Réponses des connexions autorisées (suivi d'état)",
    "SYS-INVALIDE": "Paquets invalides",
    "SYS-USURP": "Anti-usurpation : une zone n'émet qu'avec ses propres adresses",
    "SYS-REGIE": "Accès de la régie (ports publiés R01-R07)",
    "REFUS-ITOT": "Refus journalisé : bureautique ou IoT vers production / supervision",
    "REFUS-DMZOT": "Refus journalisé : DMZ vers production / supervision",
    "REFUS-SORTIE": "Refus journalisé : sortie hors laboratoire",
    "REFUS-GESTION": "Refus journalisé : accès de gestion non listé",
    "REFUS-INTERZONE": "Refus journalisé : autre flux interzone",
}

NOM_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,11}$")
PORTS_RE = re.compile(r"^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$")


class ErreurPolitique(ValueError):
    pass


def texte_sur(s, n=80):
    """Commentaire sans guillemets, barres obliques inverses ni retours : il finit dans nftables."""
    s = re.sub(r'["\\\n\r\t]', " ", str(s or ""))
    return s.strip()[:n]


# ---------------------------------------------------------------------------------------------
# Validation et résolution des objets
# ---------------------------------------------------------------------------------------------
def valider(pol):
    """Contrôle complet ; renvoie la politique normalisée ou lève ErreurPolitique (message en français)."""
    if not isinstance(pol, dict):
        raise ErreurPolitique("politique : objet JSON attendu")
    obj = pol.get("objets") or {}
    out = {"nom": texte_sur(pol.get("nom"), 120), "objets": {"reseaux": [], "hotes": [], "groupes": [], "services": []},
           "regles": []}
    noms = {}

    def nom_libre(n, genre):
        if not isinstance(n, str) or not NOM_RE.match(n):
            raise ErreurPolitique(f"{genre} : nom invalide « {n} » (lettre puis lettres, chiffres ou _, 32 max)")
        if n.lower() == "any" or n in noms:
            raise ErreurPolitique(f"{genre} : le nom « {n} » est déjà utilisé")
        noms[n] = genre

    for r in obj.get("reseaux", []):
        nom_libre(r.get("nom"), "réseau")
        try:
            net = ipaddress.IPv4Network(r.get("cidr", ""), strict=True)
        except ValueError:
            raise ErreurPolitique(f"réseau {r.get('nom')} : CIDR invalide « {r.get('cidr')} »")
        out["objets"]["reseaux"].append({"nom": r["nom"], "cidr": str(net), "commentaire": texte_sur(r.get("commentaire"))})
    for h in obj.get("hotes", []):
        nom_libre(h.get("nom"), "hôte")
        try:
            ip = ipaddress.IPv4Address(h.get("ip", ""))
        except ValueError:
            raise ErreurPolitique(f"hôte {h.get('nom')} : adresse IPv4 invalide « {h.get('ip')} »")
        out["objets"]["hotes"].append({"nom": h["nom"], "ip": str(ip), "commentaire": texte_sur(h.get("commentaire"))})
    adresses = {h["nom"] for h in out["objets"]["hotes"]} | {r["nom"] for r in out["objets"]["reseaux"]}
    for g in obj.get("groupes", []):
        nom_libre(g.get("nom"), "groupe")
        m = g.get("membres") or []
        if not m or any(x not in adresses for x in m):
            raise ErreurPolitique(f"groupe {g.get('nom')} : membres inconnus ou vides ({', '.join(x for x in m if x not in adresses) or 'aucun'})")
        out["objets"]["groupes"].append({"nom": g["nom"], "membres": list(dict.fromkeys(m)), "commentaire": texte_sur(g.get("commentaire"))})
    for s in obj.get("services", []):
        nom_libre(s.get("nom"), "service")
        if s.get("proto") not in ("tcp", "udp"):
            raise ErreurPolitique(f"service {s.get('nom')} : protocole tcp ou udp attendu")
        p = str(s.get("ports", "")).replace(" ", "")
        if not PORTS_RE.match(p) or any(not 1 <= int(x) <= 65535 for x in re.split(r"[,-]", p)):
            raise ErreurPolitique(f"service {s.get('nom')} : ports invalides « {s.get('ports')} » (ex. 502, 53,123 ou 8000-8010)")
        out["objets"]["services"].append({"nom": s["nom"], "proto": s["proto"], "ports": p, "commentaire": texte_sur(s.get("commentaire"))})

    adr_ou_groupe = adresses | {g["nom"] for g in out["objets"]["groupes"]}
    services = {s["nom"] for s in out["objets"]["services"]}
    ids = set()
    for i, r in enumerate(pol.get("regles", []), 1):
        rid = r.get("id")
        if not isinstance(rid, str) or not ID_RE.match(rid) or rid in ids or rid.startswith(("SYS", "REFUS", "R0")):
            raise ErreurPolitique(f"règle n° {i} : identifiant invalide ou en double « {rid} »")
        ids.add(rid)
        n = {"id": rid, "actif": bool(r.get("actif", True)), "profil": r.get("profil", "tous"),
             "action": r.get("action"), "journal": bool(r.get("journal")), "commentaire": texte_sur(r.get("commentaire"))}
        if n["profil"] not in ("tous",) + PROFILS:
            raise ErreurPolitique(f"règle {rid} : profil tous, protege ou permissif attendu")
        if n["action"] not in ACTIONS:
            raise ErreurPolitique(f"règle {rid} : action passer, bloquer ou rejeter attendue")
        for champ, permis in (("source", adr_ou_groupe), ("destination", adr_ou_groupe), ("service", services)):
            v = r.get(champ) or []
            if isinstance(v, str):
                v = [v]
            v = [x for x in v if x != "any"]
            inconnus = [x for x in v if x not in permis]
            if inconnus:
                raise ErreurPolitique(f"règle {rid} : {champ} inconnu(e) : {', '.join(inconnus)}")
            n[champ] = list(dict.fromkeys(v))
        out["regles"].append(n)
    return out


def index_objets(pol):
    o = pol["objets"]
    return ({h["nom"]: h for h in o["hotes"]}, {r["nom"]: r for r in o["reseaux"]},
            {g["nom"]: g for g in o["groupes"]}, {s["nom"]: s for s in o["services"]})


def resoudre_adresses(pol, noms):
    """Noms d'objets -> réseaux IPv4 fusionnés (liste vide = toute adresse)."""
    hotes, reseaux, groupes, _ = index_objets(pol)
    nets = []
    for n in noms:
        for m in groupes[n]["membres"] if n in groupes else [n]:
            nets.append(ipaddress.IPv4Network(hotes[m]["ip"] + "/32") if m in hotes else ipaddress.IPv4Network(reseaux[m]["cidr"]))
    return list(ipaddress.collapse_addresses(nets))


def resoudre_services(pol, noms):
    """Noms de services -> {proto: [ports]} (dict vide = tout service)."""
    _, _, _, services = index_objets(pol)
    par = {}
    for n in noms:
        s = services[n]
        par.setdefault(s["proto"], []).extend(s["ports"].split(","))
    return par


def actives(pol, profil):
    return [r for r in pol["regles"] if r["actif"] and r["profil"] in ("tous", profil)]


# ---------------------------------------------------------------------------------------------
# Génération nftables
# ---------------------------------------------------------------------------------------------
def _ens(items):
    items = [str(x) for x in items]
    return items[0] if len(items) == 1 else "{ " + ", ".join(items) + " }"


def regle_nft(pol, r):
    src, dst = resoudre_adresses(pol, r["source"]), resoudre_adresses(pol, r["destination"])
    base = ""
    if src:
        base += f"ip saddr {_ens(n.with_prefixlen if n.prefixlen < 32 else n.network_address for n in src)} "
    if dst:
        base += f"ip daddr {_ens(n.with_prefixlen if n.prefixlen < 32 else n.network_address for n in dst)} "
    verbe = {"passer": "accept", "bloquer": "drop", "rejeter": "reject"}[r["action"]]
    etiquette = {"passer": "PASSE", "bloquer": "BLOQUE", "rejeter": "REJETE"}[r["action"]]
    log = f'log prefix "PF {etiquette} {r["id"]} " group 1 ' if r["journal"] else ""
    com = f'comment "[{r["id"]}] {r["commentaire"]}"'
    svc = resoudre_services(pol, r["service"])
    if not svc:
        return [f"{base}{log}counter {verbe} {com}"]
    return [f"{base}{proto} dport {_ens(ports)} {log}counter {verbe} {com}" for proto, ports in sorted(svc.items())]


def generer(pol, profil):
    L = [
        "#!/usr/sbin/nft -f",
        f"# Généré par politique.py — profil {profil} — {time.strftime('%Y-%m-%d %H:%M:%S')}",
        "# Ne pas modifier : la source est la politique JSON (console web ou fichier).",
        "flush ruleset",
        f'include "{RUN}/interfaces.nft"',
        "",
        "table inet usine {",
        "    chain regie_dnat {",
        "        type nat hook prerouting priority dstnat; policy accept;",
    ]
    for rid, port, ip, dport, txt in REGIE:
        L.append(f'        iifname $IF_REGIE tcp dport {port} counter dnat ip to {ip}:{dport} comment "[{rid}] {txt}"')
    L += [
        "    }",
        "",
        "    chain input {",
        "        type filter hook input priority filter; policy drop;",
        "        ct state established,related accept",
        "        iif lo accept",
        '        icmp type echo-request limit rate 20/second accept comment "[SYS-PING] ping des passerelles .1"',
        f'        iifname $IF_REGIE tcp dport {CONSOLE_PORT} counter accept comment "[SYS-CONSOLE] console depuis la régie"',
        f'        ip saddr 10.77.99.10 tcp dport {{ 443, {CONSOLE_PORT} }} counter accept comment "[F11] gestion depuis le pilotage"',
        '        log prefix "PF REFUS vers-pare-feu " group 1 counter drop comment "[REFUS-PF] accès au pare-feu"',
        "    }",
        "",
        "    chain forward {",
        "        type filter hook forward priority filter; policy drop;",
        '        ct state established,related counter accept comment "[SYS-ETAT] réponses"',
        '        ct state invalid counter drop comment "[SYS-INVALIDE] paquets invalides"',
    ]
    for z, var in IFVAR.items():
        L.append(f'        iifname ${var} ip saddr != 10.77.{z}.0/24 log prefix "PF REFUS usurpation " group 1 '
                 f'counter drop comment "[SYS-USURP] zone {z}"')
    L.append('        iifname $IF_REGIE ct status dnat counter accept comment "[SYS-REGIE] accès régie R01-R07"')
    L.append("")
    L.append(f"        # --- Règles de la politique (profil {profil}) ---")
    for r in actives(pol, profil):
        for ligne in regle_nft(pol, r):
            L.append("        " + ligne)
    L += [
        "",
        "        # --- Refus finaux journalisés (§7) ---",
        '        iifname { $IF_BUREAU, $IF_IOT } oifname { $IF_PRODUCTION, $IF_SUPERVISION } log prefix "PF REFUS IT/IoT->OT " group 1 counter drop comment "[REFUS-ITOT]"',
        '        iifname $IF_DMZ oifname { $IF_PRODUCTION, $IF_SUPERVISION } log prefix "PF REFUS DMZ->OT " group 1 counter drop comment "[REFUS-DMZOT]"',
        '        oifname $IF_REGIE log prefix "PF REFUS sortie " group 1 counter drop comment "[REFUS-SORTIE]"',
        '        oifname $IF_ADMIN log prefix "PF REFUS gestion " group 1 counter drop comment "[REFUS-GESTION]"',
        '        log prefix "PF REFUS interzone " group 1 counter drop comment "[REFUS-INTERZONE]"',
        "    }",
        "}",
        "",
    ]
    return "\n".join(L)


def nft(*args, entree=None):
    return subprocess.run(["nft", *args], input=entree, capture_output=True, text=True)


def verifier_nft(texte):
    r = nft("-c", "-f", "-", entree=texte)
    if r.returncode:
        raise ErreurPolitique("nftables refuse le jeu de règles : " + r.stderr.strip()[-600:])


def appliquer_nft(texte):
    verifier_nft(texte)
    r = nft("-f", "-", entree=texte)
    if r.returncode:
        raise ErreurPolitique("échec de l'application : " + r.stderr.strip()[-600:])
    os.makedirs(RUN, exist_ok=True)
    with open(os.path.join(RUN, "regles-generees.nft"), "w") as f:
        f.write(texte)


# ---------------------------------------------------------------------------------------------
# Stockage : politique en vigueur, brouillon, profil, historique
# ---------------------------------------------------------------------------------------------
def _chemin(n):
    return os.path.join(LIB, n)


def lire_json(n, defaut=None):
    try:
        with open(_chemin(n)) as f:
            return json.load(f)
    except (OSError, ValueError):
        return defaut


def ecrire_json(n, data):
    os.makedirs(os.path.dirname(_chemin(n)), exist_ok=True)
    tmp = _chemin(n) + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, _chemin(n))


def reference():
    with open(os.path.join(ETC, "politique-reference.json")) as f:
        return valider(json.load(f))


def en_vigueur():
    pol = lire_json("politique.json")
    return valider(pol) if pol else reference()


def profil_actif():
    p = (lire_json("etat.json") or {}).get("profil")
    return p if p in PROFILS else (os.environ.get("FW_PROFIL") if os.environ.get("FW_PROFIL") in PROFILS else "protege")


def historiser(pol, auteur, commentaire):
    hist = lire_json("historique/index.json", [])
    v = (hist[-1]["version"] + 1) if hist else 1
    ecrire_json(f"historique/v{v:04d}.json", pol)
    hist.append({"version": v, "date": time.time(), "auteur": auteur, "commentaire": texte_sur(commentaire, 120),
                 "regles": len(pol["regles"])})
    ecrire_json("historique/index.json", hist[-200:])
    return v


def appliquer(pol=None, profil=None, auteur="système", commentaire="", historique=True):
    """Valide, génère, vérifie et applique ; enregistre la politique et l'historique. Renvoie la version."""
    pol = valider(pol) if pol is not None else en_vigueur()
    profil = profil or profil_actif()
    if profil not in PROFILS:
        raise ErreurPolitique("profil inconnu")
    appliquer_nft(generer(pol, profil))
    ecrire_json("politique.json", pol)
    ecrire_json("etat.json", {"profil": profil, "applique_le": time.time(), "par": auteur})
    return historiser(pol, auteur, commentaire) if historique else None


def initialiser():
    """Au démarrage : politique persistée (volume) ou référence, puis application."""
    if not os.path.exists(_chemin("politique.json")):
        appliquer(reference(), auteur="démarrage", commentaire="politique de référence")
    else:
        appliquer(auteur="démarrage", historique=False)


# ---------------------------------------------------------------------------------------------
# Lecture de l'état : compteurs, interfaces, journal
# ---------------------------------------------------------------------------------------------
def compteurs():
    """{identifiant: {"paquets", "octets"}} depuis nft -j (commentaires « [ID] … »)."""
    r = nft("-j", "list", "table", "inet", "usine")
    out = {}
    try:
        data = json.loads(r.stdout)["nftables"]
    except (ValueError, KeyError):
        return out
    for item in data:
        rule = item.get("rule")
        if not rule:
            continue
        m = re.match(r"\[([^\]]+)\]", rule.get("comment", ""))
        if not m:
            continue
        rid = m.group(1)
        for e in rule.get("expr", []):
            if "counter" in e:
                c = out.setdefault(rid, {"paquets": 0, "octets": 0})
                c["paquets"] += e["counter"]["packets"]
                c["octets"] += e["counter"]["bytes"]
    return out


def interfaces():
    r = subprocess.run(["ip", "-j", "addr"], capture_output=True, text=True)
    out = []
    for i in json.loads(r.stdout or "[]"):
        if i["ifname"] == "lo":
            continue
        adrs = [f"{a['local']}/{a['prefixlen']}" for a in i.get("addr_info", []) if a.get("family") == "inet"]
        zone = next((a.split(".")[2] for a in adrs if a.startswith("10.77.")), None)
        out.append({"nom": i["ifname"], "etat": i.get("operstate"), "adresses": adrs, "zone": zone,
                    "libelle": ZONES.get(zone, "Régie (hôte)") if zone or i["ifname"] == "regie" else ""})
    return sorted(out, key=lambda x: x["nom"])


LIGNE_RE = re.compile(r"^(\w{3}\s+\d+\s[\d:]{8})\s+\S+\s+(PF .*?)\s+IN=(.*)$")


def journal(n=300):
    try:
        with open(os.path.join(RUN, "journal.log"), errors="replace") as f:
            lignes = f.readlines()[-n:]
    except OSError:
        return []
    out = []
    for l in lignes:
        m = LIGNE_RE.match(l.strip())
        if not m:
            continue
        kv = dict(re.findall(r"(\w+)=(\S*)", "IN=" + m.group(3)))
        out.append({"heure": m.group(1), "type": m.group(2).strip(), "entree": kv.get("IN"), "sortie": kv.get("OUT"),
                    "src": kv.get("SRC"), "dst": kv.get("DST"), "proto": kv.get("PROTO"),
                    "spt": kv.get("SPT"), "dpt": kv.get("DPT")})
    return out


# ---------------------------------------------------------------------------------------------
# Test d'un flux (« vérifier la politique ») : même logique d'évaluation que le jeu généré
# ---------------------------------------------------------------------------------------------
def zone_de(ip):
    ip = ipaddress.IPv4Address(ip)
    for z in ZONES:
        if ip in ipaddress.IPv4Network(f"10.77.{z}.0/24"):
            return z
    return None


def tester(pol, profil, src, dst, proto, port):
    try:
        s, d = ipaddress.IPv4Address(src), ipaddress.IPv4Address(dst)
    except ValueError:
        raise ErreurPolitique("adresses IPv4 attendues")
    if proto not in ("tcp", "udp", "icmp"):
        raise ErreurPolitique("protocole tcp, udp ou icmp")
    port = int(port or 0)
    zs, zd = zone_de(src), zone_de(dst)
    res = {"zone_source": zs, "zone_destination": zd, "regle": None, "decision": None, "explication": ""}
    if zs is None:
        res.update(decision="hors périmètre", explication="La source n'appartient à aucune zone du laboratoire.")
        return res
    if zd == zs:
        res.update(decision="local", explication=f"Flux interne à la zone {zs} ({ZONES[zs]}) : il ne traverse pas le pare-feu. "
                   "Seules les protections des services eux-mêmes s'appliquent.")
        return res
    if zd and d == ipaddress.IPv4Address(f"10.77.{zd}.1"):
        ok = proto == "icmp" or (str(s) == "10.77.99.10" and port in (443, CONSOLE_PORT))
        res.update(decision="passer" if ok else "refus", regle="SYS-PING" if proto == "icmp" else ("F11" if ok else "REFUS-PF"),
                   explication="Destination : le pare-feu lui-même (chaîne input).")
        return res
    for r in actives(pol, profil):
        if r["source"] and not any(s in n for n in resoudre_adresses(pol, r["source"])):
            continue
        if r["destination"] and not any(d in n for n in resoudre_adresses(pol, r["destination"])):
            continue
        if r["service"]:
            svc = resoudre_services(pol, r["service"])
            if proto not in svc or not any(_port_dans(port, p) for p in svc[proto]):
                continue
        res.update(regle=r["id"], decision=r["action"],
                   explication=f"Première règle correspondante : {r['id']} — {r['commentaire']}")
        return res
    if zs in ("10", "50") and zd in ("40", "30"):
        rid = "REFUS-ITOT"
    elif zs == "20" and zd in ("40", "30"):
        rid = "REFUS-DMZOT"
    elif zd is None:
        rid = "REFUS-SORTIE"
    elif zd == "99":
        rid = "REFUS-GESTION"
    else:
        rid = "REFUS-INTERZONE"
    res.update(regle=rid, decision="refus", explication=f"Aucune règle ne correspond : refus final journalisé ({SYSTEME[rid]}).")
    return res


def _port_dans(port, spec):
    if "-" in spec:
        a, b = spec.split("-")
        return int(a) <= port <= int(b)
    return port == int(spec)


# ---------------------------------------------------------------------------------------------
if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "appliquer"
    try:
        if cmd == "initialiser":
            initialiser()
        elif cmd == "appliquer":
            appliquer(auteur="fw", historique=False)
        elif cmd == "profil":
            appliquer(profil=sys.argv[2], auteur="fw", historique=False)
        elif cmd == "generer":
            print(generer(en_vigueur(), profil_actif()))
        elif cmd == "reinitialiser":
            appliquer(reference(), auteur="fw", commentaire="retour à la politique de référence")
        else:
            sys.exit("commandes : initialiser | appliquer | profil <protege|permissif> | generer | reinitialiser")
        if cmd != "generer":
            print(f"politique appliquée — profil {profil_actif()}")
    except ErreurPolitique as e:
        sys.exit(f"ERREUR : {e}")

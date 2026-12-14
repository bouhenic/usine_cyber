"""
Tests de recette : REC-03, REC-04, REC-05, REC-09, contrôle d'accès, IoT, REC-11 et REC-12 (zones et pare-feu).

Usage (depuis la racine du projet, pile lancée par `docker compose up -d`) :
    python3 tests/recette.py
    python3 tests/recette.py --sans-docker   # REC-05 suppose alors la supervision arrêtée

REC-09 nécessite aiohttp sur le poste de test (pip install aiohttp) ; sinon il est sauté.
"""
import argparse
import asyncio
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "common"))
from modbus import ModbusClient, ModbusError, to_uint32

results = []


def check(test, label, ok, detail=""):
    results.append((test, label, ok))
    print(f"  [{'OK ' if ok else 'ÉCHEC'}] {label}" + (f" — {detail}" if detail else ""))


async def rec03(c):
    print("REC-03  Client Modbus externe : lecture des quatre tables, écritures valides")
    ir = await c.read_input_registers(0, 8)
    di = await c.read_discrete_inputs(0, 8)
    co = await c.read_coils(0, 4)
    hr = await c.read_holding_registers(0, 3)
    check("REC-03", "lecture IR 0..7, DI 0..7, coils 0..3, HR 0..2", len(ir) == 8 and len(di) == 8 and len(co) == 4 and len(hr) == 3,
          f"niveaux {ir[0] / 10} % / {ir[1] / 10} %, bouteilles {to_uint32(ir[4], ir[5])}")
    check("REC-03", "échelles plausibles (0..1000 et INT16)", 0 <= ir[0] <= 1000 and 0 <= ir[1] <= 1000)
    await c.write_register(1, 550)
    check("REC-03", "écriture HR 1 = 550 puis relecture", (await c.read_holding_registers(1, 1))[0] == 550)
    await c.write_register(0, 2)                       # manuel
    await c.write_register(2, int(time.time()) & 0xFFFF)  # présence
    await c.write_coil(1, 1)                            # vanne d'entrée
    await asyncio.sleep(1.2)
    check("REC-03", "écriture coil 1 en manuel, relecture de la demande", (await c.read_coils(1, 1))[0] == 1)
    await c.write_register(0, 1)                       # retour en automatique
    await c.write_coil(0, 0)
    await asyncio.sleep(0.3)
    alarms = (await c.read_input_registers(6, 1))[0]
    check("REC-03", "coil écrit en automatique : accepté puis signalé ignoré (IR 6 bit 5)", alarms & 0x20 != 0, f"IR6 = 0b{alarms:06b}")
    await c.write_register(1, 600)


async def rec04(c):
    print("REC-04  Adresses et valeurs invalides")
    before = await c.read_holding_registers(0, 3)
    cases = [
        ("lecture IR 8 (hors contrat)", lambda: c.read_input_registers(8, 1), 2),
        ("lecture coils 2..5 (dépasse)", lambda: c.read_coils(2, 4), 2),
        ("écriture HR 0 = 7 (mode inconnu)", lambda: c.write_register(0, 7), 3),
        ("écriture HR 1 = 999 (consigne hors bornes)", lambda: c.write_register(1, 999), 3),
        ("écriture HR 3 (inexistant)", lambda: c.write_register(3, 1), 2),
    ]
    for label, call, code in cases:
        try:
            await call()
            check("REC-04", label, False, "accepté")
        except ModbusError as e:
            check("REC-04", label, e.code == code, f"exception {e.code:02d}")
    check("REC-04", "aucun registre modifié par les refus", await c.read_holding_registers(0, 3) == before)


async def rec05(c, docker):
    print("REC-05  Coupure de la supervision")
    if docker:
        compose("stop", "supervision")
    try:
        await c.write_register(0, 1)
        await asyncio.sleep(7)
        st = (await c.read_input_registers(7, 1))[0]
        check("REC-05", "mode automatique maintenu 7 s sans supervision", st == 1, f"état du cycle {st}")
        await c.write_register(0, 2)
        pres = (await c.read_holding_registers(2, 1))[0]
        await c.write_register(2, (pres + 1) & 0xFFFF)          # une valeur nouvelle = présence renouvelée
        await c.write_coils(0, [0, 1, 0, 0])
        t0 = time.monotonic()
        while time.monotonic() - t0 < 9:
            st = (await c.read_input_registers(7, 1))[0]
            if st == 3:
                break
            await asyncio.sleep(0.2)
        dt = time.monotonic() - t0
        co = await c.read_coils(0, 4)
        check("REC-05", "repli en manuel après ~5 s sans présence", st == 3 and 4.5 <= dt <= 6.5, f"{dt:.1f} s")
        check("REC-05", "commandes ramenées à zéro", co == [0, 0, 0, 0], str(co))
        await c.write_register(0, 1)
    finally:
        if docker:
            compose("start", "supervision")


async def rec09(c, url):
    print("REC-09  Commande depuis une session de consultation")
    try:
        import aiohttp
    except ImportError:
        print("  [SAUTÉ] aiohttp absent")
        return
    before = (await c.read_holding_registers(0, 1))[0]
    target = 0 if before != 0 else 1
    async with aiohttp.ClientSession() as s:
        async with s.ws_connect(f"{url}/ws/consultation") as ws:
            await ws.send_str(json.dumps({"type": "commande", "id": 1, "action": "mode", "valeur": target}))
            ack = None
            async for m in ws:
                d = json.loads(m.data)
                if d.get("type") == "acquittement":
                    ack = d
                    break
    check("REC-09", "refus côté serveur", ack and ack["statut"] == "refuse", ack and ack["detail"])
    await asyncio.sleep(1.5)
    check("REC-09", "aucune écriture Modbus (HR 0 inchangé)", (await c.read_holding_registers(0, 1))[0] == before)


def rec_acces(url):
    print("ACCÈS  Centrale de contrôle d'accès de la visite")
    import urllib.request
    def badge(lecteur, technos):
        req = urllib.request.Request(f"{url}/api/acces/badge", data=json.dumps({"lecteur": lecteur, "technos": technos}).encode(),
                                     headers={"Content-Type": "application/json"})
        return json.load(urllib.request.urlopen(req, timeout=3))
    r = badge("atelier", {"125k": "0A1B2C3D4E"})
    check("ACCÈS", "visiteur refusé à l'atelier", r["decision"] == "refus", r["raison"])
    r = badge("controle", {"desfire": "04A3F2C1D9E280"})
    check("ACCÈS", "opérateur accepté en salle de contrôle", r["decision"] == "accès")
    r = badge("technique", {"desfire": "04A3F2C1D9E280"})
    check("ACCÈS", "opérateur refusé au local technique", r["decision"] == "refus", r["raison"])
    r = badge("technique", {"125k": "1200345678"})
    check("ACCÈS", "technicien accepté au local technique", r["decision"] == "accès")
    j = json.load(urllib.request.urlopen(f"{url}/api/acces", timeout=3))["journal"]
    check("ACCÈS", "passages journalisés", len(j) >= 4 and j[-1]["titulaire"] == "J. Durand")


def rec_iot(url, attente=90):
    """Chaîne LoRaWAN : les deux capteurs de l'entrepôt remontent jusqu'à la supervision."""
    print("IOT    Capteurs LoRaWAN -> passerelle -> ChirpStack -> MQTT -> supervision")
    import urllib.request
    fin, etat = time.time() + attente, None
    while time.time() < fin:
        etat = json.load(urllib.request.urlopen(f"{url}/api/etat", timeout=3)).get("iot")
        if etat and len([c for c in etat["capteurs"] if not c["perime"]]) >= 2:
            break
        time.sleep(3)
    check("IOT", "chaîne LoRaWAN activée dans la supervision", etat is not None)
    if not etat:
        return
    check("IOT", "supervision abonnée au broker MQTT", etat["connecte"], etat["broker"])
    frais = [c for c in etat["capteurs"] if not c["perime"]]
    check("IOT", "2 capteurs à jour (uplinks OTAA déchiffrés)", len(frais) >= 2, ", ".join(c["nom"] for c in frais))
    for c in frais:
        check("IOT", f"{c['nom']} : mesures décodées plausibles",
              -20 < c["temperature"] < 50 and 0 <= c["humidite"] <= 100 and isinstance(c["porte"], bool),
              f"{c['temperature']} °C, {c['humidite']} %, FCnt {c['fcnt']}")


# --- REC-11 / REC-12 : zones et pare-feu ----------------------------------------------------
SONDE = ("import socket,sys\ns=socket.socket();s.settimeout(1.5)\n"
         "try:\n s.connect((sys.argv[1],int(sys.argv[2])));print('ouvert')\n"
         "except ConnectionRefusedError: print('ferme')\n"
         "except OSError: print('filtre')")

# (service source, IP source, destination, port, attendu en profil protégé, flux)
MATRICE = [
    ("pc-bureau",        "10.77.10.10", "10.77.20.10", 8080, "ouvert", "F01 bureautique -> consultation DMZ"),
    ("pc-bureau",        "10.77.10.10", "10.77.40.10", 502,  "filtre", "refus IT -> automate"),
    ("pc-bureau",        "10.77.10.10", "10.77.30.10", 8080, "filtre", "refus IT -> supervision"),
    ("pc-bureau",        "10.77.10.10", "10.77.20.20", 1883, "filtre", "refus IT -> relais MQTT"),
    ("poste-ingenierie", "10.77.30.20", "10.77.30.10", 8080, "ouvert", "F02 poste opérateur -> IHM (local zone 30)"),
    ("poste-ingenierie", "10.77.30.20", "10.77.40.10", 502,  "filtre", "refus poste opérateur -> automate (seule la supervision : F03)"),
    ("supervision",      "10.77.30.10", "10.77.40.10", 502,  "ouvert", "F03 supervision -> automate"),
    ("supervision",      "10.77.30.10", "10.77.40.20", 502,  "filtre", "refus supervision -> procédé (hors matrice)"),
    ("supervision",      "10.77.30.10", "10.77.20.20", 1883, "ouvert", "F04 supervision -> relais MQTT"),
    ("consultation",     "10.77.20.10", "10.77.20.20", 1883, "ouvert", "F06 consultation -> relais (local DMZ)"),
    ("consultation",     "10.77.20.10", "10.77.40.10", 502,  "filtre", "refus DMZ -> automate"),
    ("consultation",     "10.77.20.10", "10.77.30.10", 8080, "filtre", "refus DMZ -> supervision"),
    ("automate",         "10.77.40.10", "10.77.40.20", 502,  "ouvert", "F13 automate -> E/S du procédé (local zone 40)"),
    ("automate",         "10.77.40.10", "10.77.30.10", 8080, "filtre", "refus production -> supervision"),
    ("procede",          "10.77.40.20", "10.77.20.20", 1883, "filtre", "refus production -> DMZ"),
    ("lorawan-emulateur","10.77.50.20", "10.77.50.11", 1883, "ouvert", "F07 passerelle -> broker privé (local zone 50)"),
    ("lorawan-emulateur","10.77.50.20", "10.77.20.20", 1883, "filtre", "refus IoT -> relais (seul ChirpStack : F05)"),
    ("pc-entrepot",      "10.77.50.40", "10.77.40.10", 502,  "filtre", "refus IoT -> automate"),
    ("pc-entrepot",      "10.77.50.40", "10.77.20.20", 1883, "filtre", "refus IoT -> relais MQTT"),
    ("supervision",      "10.77.30.10", "192.0.2.10",  443,  "filtre", "refus sortie hors laboratoire"),
]
# Écarts attendus en profil permissif (règles P1 et P2)
PERMISSIF = {("pc-bureau", "10.77.40.10", 502): "ouvert", ("poste-ingenierie", "10.77.40.10", 502): "ouvert",
             ("pc-entrepot", "10.77.20.20", 1883): "ouvert", ("lorawan-emulateur", "10.77.20.20", 1883): "ouvert"}


def compose(*args, check=False):
    return subprocess.run(["docker", "compose", *args], capture_output=True, text=True, check=check)


def sonde(svc, ip, port):
    py = "python3" if svc.startswith(("pc-", "poste-")) else "python"
    r = compose("exec", "-T", svc, py, "-c", SONDE, ip, str(port))
    return r.stdout.strip() or f"erreur : {r.stderr.strip()[:80]}"


def rec11():
    print("REC-11 Matrice des flux depuis chaque zone (profil protégé puis permissif)")
    compose("exec", "-T", "pare-feu", "fw", "profil", "protege", check=True)
    compose("exec", "-T", "pare-feu", "fw", "zero")
    for svc, src, ip, port, attendu, flux in MATRICE:
        r = sonde(svc, ip, port)
        check("REC-11", f"{flux} : {src} -> {ip}:{port} {attendu}", r == attendu, r if r != attendu else "")
    j = compose("exec", "-T", "pare-feu", "fw", "journal", "200").stdout
    check("REC-11", "refus IT -> automate journalisé par le pare-feu",
          "PF REFUS IT/IoT->OT" in j and "SRC=10.77.10.10" in j and "DPT=502" in j)
    check("REC-11", "refus DMZ -> OT journalisé", "PF REFUS DMZ->OT" in j and "SRC=10.77.20.10" in j)
    compose("exec", "-T", "pare-feu", "fw", "profil", "permissif", check=True)
    for (svc, ip, port), attendu in PERMISSIF.items():
        r = sonde(svc, ip, port)
        check("REC-11", f"profil permissif : {svc} -> {ip}:{port} {attendu}", r == attendu, r if r != attendu else "")
    compose("exec", "-T", "pare-feu", "fw", "profil", "protege", check=True)
    r = sonde("pc-bureau", "10.77.40.10", 502)
    check("REC-11", "retour au profil protégé : IT -> automate de nouveau filtré", r == "filtre", r)


def rec12():
    print("REC-12 Chemins indirects : ports publiés, IPv6, interfaces multiples")
    ps = [json.loads(l) for l in compose("ps", "--format", "json").stdout.splitlines() if l.strip()]
    publie = sorted({p["Service"] for p in ps for x in p.get("Publishers") or [] if x.get("PublishedPort")})
    check("REC-12", "seul portail-regie publie des ports sur l'hôte (pas le pare-feu)", publie == ["portail-regie"], ", ".join(publie))
    ips = {p["Service"]: p for p in ps}
    multi, v6 = [], []
    for svc in ips:
        if svc == "pare-feu":                 # seul conteneur multi-zones, par construction
            continue
        cid = compose("ps", "-q", svc).stdout.strip()
        if not cid:
            continue
        nets = json.loads(subprocess.run(["docker", "inspect", "-f", "{{json .NetworkSettings.Networks}}", cid],
                                         capture_output=True, text=True).stdout or "{}")
        if len(nets) > 1:
            multi.append(svc)
        v6 += [svc for n in nets.values() if n.get("GlobalIPv6Address")]
    check("REC-12", "aucun conteneur métier sur plusieurs zones", not multi, ", ".join(multi))
    check("REC-12", "aucune adresse IPv6 attribuée", not v6, ", ".join(v6))
    r = compose("exec", "-T", "pc-bureau", "ip", "route", "show", "default").stdout
    check("REC-12", "la route par défaut d'une zone est le pare-feu (.1)", "via 10.77.10.1" in r, r.strip())


def rec_console(url="http://127.0.0.1:8444"):
    """Console du pare-feu : authentification, rôles, protection CSRF, simulation (sans modifier la politique)."""
    print("CONSOLE Console d'administration du pare-feu")
    import http.cookiejar
    import urllib.error
    import urllib.request
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def req(m, p, d=None, csrf=True):
        r = urllib.request.Request(url + p, method=m, data=None if d is None else json.dumps(d).encode(),
                                   headers={"Content-Type": "application/json", **({"X-Console": "1"} if csrf else {})})
        try:
            with op.open(r, timeout=10) as x:
                return x.status, json.loads(x.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, {}
    check("CONSOLE", "API refusée sans session", req("GET", "/api/etat")[0] == 401)
    mdp = os.environ.get("FW_MDP_AUDITEUR", "audit")
    check("CONSOLE", "connexion du compte auditeur", req("POST", "/api/connexion", {"compte": "auditeur", "mdp": mdp})[0] == 200)
    code, pol = req("GET", "/api/politique")
    check("CONSOLE", "lecture de la politique", code == 200 and len(pol["vigueur"]["regles"]) >= 8)
    check("CONSOLE", "écriture refusée au rôle auditeur", req("PUT", "/api/brouillon", pol["vigueur"])[0] == 403)
    check("CONSOLE", "requête sans en-tête X-Console refusée", req("POST", "/api/tester", {}, csrf=False)[0] == 403)
    code, r = req("POST", "/api/tester", {"src": "10.77.10.10", "dst": "10.77.40.10", "proto": "tcp", "port": 502, "profil": "protege"})
    check("CONSOLE", "simulation IT -> automate : refus final IT/IoT->OT", r.get("regle") == "REFUS-ITOT", str(r.get("decision")))
    code, r = req("POST", "/api/tester", {"src": "10.77.30.10", "dst": "10.77.40.10", "proto": "tcp", "port": 502})
    check("CONSOLE", "simulation supervision -> automate : règle F03", r.get("regle") == "F03")


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--modbus", default="127.0.0.1:1502")
    ap.add_argument("--ihm", default="http://127.0.0.1:8080")
    ap.add_argument("--sans-docker", action="store_true")
    ap.add_argument("--tests", default="03,04,09,acces,iot,11,12,console,05", help="sous-ensemble, ex. 03,04")
    a = ap.parse_args()
    host, port = a.modbus.split(":")
    c = ModbusClient(host, int(port), timeout=2)
    t = a.tests.split(",")
    if "03" in t: await rec03(c)
    if "04" in t: await rec04(c)
    if "09" in t: await rec09(c, a.ihm)
    if "acces" in t: rec_acces(a.ihm)
    if "iot" in t: rec_iot(a.ihm)
    if "11" in t: rec11()
    if "12" in t: rec12()
    if "console" in t: rec_console()
    if "05" in t: await rec05(c, not a.sans_docker)
    await c.close()
    ko = [r for r in results if not r[2]]
    print(f"\n{len(results) - len(ko)}/{len(results)} vérifications réussies")
    sys.exit(1 if ko else 0)


if __name__ == "__main__":
    asyncio.run(main())

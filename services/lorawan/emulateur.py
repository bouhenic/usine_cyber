"""
Émulateur LoRaWAN de l'entrepôt (10.77.50.20) : une passerelle + des capteurs de classe A.

Il produit de vraies trames LoRaWAN 1.0.3 (EU868) que ChirpStack accepte :
  - activation OTAA : Join-Request signée (MIC AES-CMAC avec l'AppKey), Join-Accept déchiffré,
    dérivation des clés de session NwkSKey / AppSKey ;
  - uplinks non confirmés sur le FPort 10 : charge utile chiffrée (AppSKey), MIC (NwkSKey) ;
  - transport passerelle -> ChirpStack Gateway Bridge par le protocole « Semtech UDP packet forwarder »
    (PUSH_DATA / PULL_DATA / PULL_RESP / TX_ACK), port UDP 1700.

Charge utile (6 octets, gros-boutiste) : 01 | température INT16 en 1/10 °C | humidité % | porte 0/1 | batterie %
  exemple 01 00 EB 37 01 5A -> 23,5 °C, 55 %, porte ouverte, batterie 90 %.
"""
import asyncio
import base64
import json
import math
import os
import random
import struct
import time
from datetime import datetime, timezone

from cryptography.hazmat.primitives import cmac
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

HERE = os.path.dirname(os.path.abspath(__file__))
CONF = json.load(open(os.environ.get("DEVICES", os.path.join(HERE, "devices.json")), encoding="utf-8"))
BRIDGE = (os.environ.get("BRIDGE_HOST", "10.77.50.15"), int(os.environ.get("BRIDGE_PORT", "1700")))
PERIODE = float(os.environ.get("PERIODE", CONF.get("periode_s", 30)))
FPORT = CONF.get("fport", 10)
FREQS = [868.1, 868.3, 868.5]


def log(event, **data):
    print(json.dumps({"ts": time.time(), "src": "emulateur-lorawan", "event": event, **data}), flush=True)


# --- Primitives cryptographiques LoRaWAN 1.0.x ---------------------------------------------
def aes_ecb(key, block):
    enc = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    return enc.update(block) + enc.finalize()


def aes_cmac(key, msg):
    c = cmac.CMAC(algorithms.AES(key))
    c.update(msg)
    return c.finalize()


def le(hexstr):
    """EUI écrit en hexadécimal (ordre lisible) -> octets en petit-boutiste, comme sur l'air."""
    return bytes.fromhex(hexstr)[::-1]


def join_request(app_key, join_eui, dev_eui, dev_nonce):
    msg = bytes([0x00]) + le(join_eui) + le(dev_eui) + struct.pack("<H", dev_nonce)
    return msg + aes_cmac(app_key, msg)[:4]


def parse_join_accept(app_key, phy):
    """Retourne (dev_addr, app_nonce, net_id) si le Join-Accept est destiné à cette AppKey, sinon None."""
    if not phy or phy[0] != 0x20 or len(phy) not in (17, 33):
        return None
    plain = aes_ecb(app_key, phy[1:])          # le serveur « chiffre » avec AES-déchiffrement : on applique AES-chiffrement
    body, mic = plain[:-4], plain[-4:]
    if aes_cmac(app_key, bytes([0x20]) + body)[:4] != mic:
        return None
    app_nonce, net_id, dev_addr = body[0:3], body[3:6], struct.unpack("<I", body[6:10])[0]
    return dev_addr, app_nonce, net_id


def session_keys(app_key, app_nonce, net_id, dev_nonce):
    tail = app_nonce + net_id + struct.pack("<H", dev_nonce)
    pad = bytes(16 - 1 - len(tail))
    return aes_ecb(app_key, b"\x01" + tail + pad), aes_ecb(app_key, b"\x02" + tail + pad)


def encrypt_payload(key, dev_addr, fcnt, payload, direction=0):
    out = bytearray()
    for i in range(math.ceil(len(payload) / 16)):
        a = bytes([0x01, 0, 0, 0, 0, direction]) + struct.pack("<II", dev_addr, fcnt) + bytes([0x00, i + 1])
        s = aes_ecb(key, a)
        chunk = payload[i * 16:(i + 1) * 16]
        out += bytes(x ^ y for x, y in zip(chunk, s))
    return bytes(out)


def data_uplink(nwk_skey, app_skey, dev_addr, fcnt, fport, payload):
    mhdr = bytes([0x40])                                         # Unconfirmed Data Up
    fhdr = struct.pack("<IBH", dev_addr, 0x00, fcnt & 0xFFFF)    # DevAddr, FCtrl, FCnt
    msg = mhdr + fhdr + bytes([fport]) + encrypt_payload(app_skey, dev_addr, fcnt, payload)
    b0 = bytes([0x49, 0, 0, 0, 0, 0]) + struct.pack("<II", dev_addr, fcnt) + bytes([0x00, len(msg)])
    return msg + aes_cmac(nwk_skey, b0 + msg)[:4]


def encode_mesure(temp, hum, porte, batterie):
    return struct.pack(">BhBBB", 0x01, round(temp * 10), round(hum), 1 if porte else 0, round(batterie))


# --- Capteur ------------------------------------------------------------------------------
class Capteur:
    def __init__(self, cfg):
        self.cfg = cfg
        self.nom = cfg["nom"]
        self.app_key = bytes.fromhex(cfg["app_key"])
        self.dev_nonce = random.randint(0, 0xFFFF)
        self.joined = False
        self.join_sent = 0.0
        self.dev_addr = self.nwk_skey = self.app_skey = None
        self.fcnt = 0
        self.porte = False
        self.batterie = 100.0 - random.random() * 8
        self.t0 = time.time()

    def mesure(self):
        t = time.time() - self.t0
        temp = self.cfg["temp_base"] + 2.5 * math.sin(t / 900) + random.gauss(0, 0.15) + (1.5 if self.porte else 0)
        hum = self.cfg["hum_base"] + 6 * math.sin(t / 1300 + 1) + random.gauss(0, 0.8)
        if random.random() < 0.15:                              # ouverture / fermeture de porte
            self.porte = not self.porte
        self.batterie = max(5.0, self.batterie - 0.02)
        return temp, max(0, min(100, hum)), self.porte, self.batterie


# --- Passerelle Semtech UDP -------------------------------------------------------------------
class Passerelle(asyncio.DatagramProtocol):
    def __init__(self, capteurs):
        self.eui = bytes.fromhex(CONF["passerelle"]["eui"])
        self.capteurs = capteurs
        self.transport = None
        self.rx = self.tx_ok = 0

    def connection_made(self, transport):
        self.transport = transport
        log("passerelle_prete", eui=CONF["passerelle"]["eui"], bridge=f"{BRIDGE[0]}:{BRIDGE[1]}")

    def _send(self, ident, body=b""):
        token = os.urandom(2)
        self.transport.sendto(bytes([2]) + token + bytes([ident]) + self.eui + body)

    def push(self, phy, label):
        now = datetime.now(timezone.utc)
        rxpk = {"time": now.isoformat().replace("+00:00", "Z"), "tmst": int(time.monotonic() * 1e6) & 0xFFFFFFFF,
                "chan": 0, "rfch": 0, "freq": random.choice(FREQS), "stat": 1, "modu": "LORA",
                "datr": "SF7BW125", "codr": "4/5", "rssi": random.randint(-95, -60),
                "lsnr": round(random.uniform(5, 10), 1), "size": len(phy), "data": base64.b64encode(phy).decode()}
        self._send(0x00, json.dumps({"rxpk": [rxpk]}).encode())
        log("uplink_radio", trame=label, taille=len(phy), freq=rxpk["freq"], rssi=rxpk["rssi"])

    def pull(self):
        self._send(0x02)

    def stat(self):
        st = {"time": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S GMT"), "rxnb": self.rx, "rxok": self.rx,
              "rxfw": self.rx, "ackr": 100.0, "dwnb": self.tx_ok, "txnb": self.tx_ok}
        self._send(0x00, json.dumps({"stat": st}).encode())

    def datagram_received(self, data, addr):
        if len(data) < 4:
            return
        ident = data[3]
        if ident == 0x03:                                           # PULL_RESP : trame descendante à émettre
            try:
                txpk = json.loads(data[4:])["txpk"]
                phy = base64.b64decode(txpk["data"])
            except (ValueError, KeyError):
                return
            self.transport.sendto(bytes([2]) + data[1:3] + bytes([0x05]) + self.eui)   # TX_ACK
            self.tx_ok += 1
            self.downlink(phy)

    def downlink(self, phy):
        if phy and phy[0] == 0x20:
            for c in self.capteurs:
                if c.joined:
                    continue
                res = parse_join_accept(c.app_key, phy)
                if res:
                    c.dev_addr, app_nonce, net_id = res
                    c.nwk_skey, c.app_skey = session_keys(c.app_key, app_nonce, net_id, c.dev_nonce)
                    c.joined, c.fcnt = True, 0
                    log("join_accept", capteur=c.nom, dev_addr=f"{c.dev_addr:08x}")
                    return
            log("join_accept_inconnu")
        else:
            log("downlink_ignore", mtype=phy[0] >> 5 if phy else None)   # commandes MAC éventuelles : non traitées


async def capteur_loop(gw, c):
    await asyncio.sleep(random.uniform(1, 5))
    while True:
        if not c.joined:
            if time.time() - c.join_sent > 12:
                c.dev_nonce = (c.dev_nonce + 1) & 0xFFFF            # un DevNonce ne doit jamais être réutilisé
                gw.push(join_request(c.app_key, c.cfg["join_eui"], c.cfg["dev_eui"], c.dev_nonce), f"join_request {c.nom}")
                c.join_sent = time.time()
                gw.rx += 1
            await asyncio.sleep(1)
            continue
        temp, hum, porte, bat = c.mesure()
        payload = encode_mesure(temp, hum, porte, bat)
        gw.push(data_uplink(c.nwk_skey, c.app_skey, c.dev_addr, c.fcnt, FPORT, payload), f"uplink {c.nom}")
        log("mesure", capteur=c.nom, fcnt=c.fcnt, payload=payload.hex(" "), temperature=round(temp, 1),
            humidite=round(hum), porte=porte, batterie=round(bat))
        c.fcnt += 1
        gw.rx += 1
        await asyncio.sleep(PERIODE + random.uniform(-2, 2))


async def main():
    capteurs = [Capteur(cfg) for cfg in CONF["capteurs"]]
    loop = asyncio.get_running_loop()
    _, gw = await loop.create_datagram_endpoint(lambda: Passerelle(capteurs), remote_addr=BRIDGE)

    async def keepalive():
        n = 0
        while True:
            gw.pull()                                               # ouvre le chemin descendant (Join-Accept)
            if n % 3 == 0:
                gw.stat()
            n += 1
            await asyncio.sleep(10)

    await asyncio.gather(keepalive(), *(capteur_loop(gw, c) for c in capteurs))


if __name__ == "__main__":
    asyncio.run(main())

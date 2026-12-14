"""
Provisionnement idempotent de ChirpStack v4 par son API gRPC (port 8080 interne).

Crée, s'ils n'existent pas : la passerelle de l'entrepôt, le profil de capteur (EU868, LoRaWAN 1.0.3,
OTAA, classe A, décodeur JavaScript), l'application « entrepot », les capteurs et leurs clés OTAA.
Tout vient de devices.json : c'est le même référentiel que l'émulateur.

Il se connecte avec le compte d'usine admin/admin : c'est une faiblesse volontaire du lab, à constater
en TP (mot de passe par défaut de l'interface web ChirpStack), puis à corriger.
"""
import json
import os
import sys
import time

import grpc
from chirpstack_api import api, common

HERE = os.path.dirname(os.path.abspath(__file__))
CONF = json.load(open(os.environ.get("DEVICES", os.path.join(HERE, "devices.json")), encoding="utf-8"))
SERVER = os.environ.get("CHIRPSTACK", "10.77.50.10:8080")
USER = os.environ.get("CS_USER", "admin")
PASSWORD = os.environ.get("CS_PASSWORD", "admin")

CODEC = r"""
// Capteur d'entrepôt (FPort 10) : 01 | temp INT16 1/10 °C | humidité % | porte | batterie %
function decodeUplink(input) {
  var b = input.bytes;
  if (input.fPort !== 10 || b.length < 6 || b[0] !== 0x01) {
    return { errors: ["trame inconnue"] };
  }
  var t = (b[1] << 8) | b[2];
  if (t & 0x8000) t -= 0x10000;
  return { data: { temperature: t / 10, humidite: b[3], porte: b[4] === 1, batterie: b[5] } };
}
"""


def log(event, **data):
    print(json.dumps({"ts": time.time(), "src": "provision-lorawan", "event": event, **data}), flush=True)


def connect():
    for essai in range(60):                          # ChirpStack met du temps à migrer sa base au premier démarrage
        try:
            ch = grpc.insecure_channel(SERVER)
            grpc.channel_ready_future(ch).result(timeout=3)
            jwt = api.InternalServiceStub(ch).Login(api.LoginRequest(email=USER, password=PASSWORD)).jwt
            return ch, [("authorization", f"Bearer {jwt}")]
        except grpc.FutureTimeoutError:
            log("attente_chirpstack", essai=essai)
        except grpc.RpcError as e:
            log("attente_chirpstack", essai=essai, code=e.code().name)
        time.sleep(3)
    sys.exit("ChirpStack injoignable")


def exists(call):
    try:
        call()
        return True
    except grpc.RpcError as e:
        if e.code() == grpc.StatusCode.NOT_FOUND:
            return False
        raise


def main():
    ch, md = connect()
    tenants = api.TenantServiceStub(ch)
    gws = api.GatewayServiceStub(ch)
    profiles = api.DeviceProfileServiceStub(ch)
    apps = api.ApplicationServiceStub(ch)
    devices = api.DeviceServiceStub(ch)

    tenant = tenants.List(api.ListTenantsRequest(limit=10), metadata=md).result[0]
    tid = tenant.id
    log("tenant", id=tid, nom=tenant.name)

    gw = CONF["passerelle"]
    if not exists(lambda: gws.Get(api.GetGatewayRequest(gateway_id=gw["eui"]), metadata=md)):
        gws.Create(api.CreateGatewayRequest(gateway=api.Gateway(
            gateway_id=gw["eui"], name=gw["nom"], description="Passerelle LoRaWAN de l'entrepôt (émulée)",
            tenant_id=tid, stats_interval=30, location=common.Location())), metadata=md)
        log("cree", objet="passerelle", eui=gw["eui"])

    pname = CONF["profil"]["nom"]
    found = [p for p in profiles.List(api.ListDeviceProfilesRequest(tenant_id=tid, limit=100), metadata=md).result
             if p.name == pname]
    if found:
        pid = found[0].id
    else:
        pid = profiles.Create(api.CreateDeviceProfileRequest(device_profile=api.DeviceProfile(
            tenant_id=tid, name=pname, description="Capteur température / humidité / porte de l'entrepôt",
            region=common.Region.EU868, mac_version=common.MacVersion.LORAWAN_1_0_3,
            reg_params_revision=common.RegParamsRevision.RP002_1_0_3, adr_algorithm_id="default",
            supports_otaa=True, uplink_interval=CONF.get("periode_s", 30),
            payload_codec_runtime=api.CodecRuntime.JS, payload_codec_script=CODEC)), metadata=md).id
        log("cree", objet="profil", id=pid)

    aname = CONF["application"]["nom"]
    found = [a for a in apps.List(api.ListApplicationsRequest(tenant_id=tid, limit=100), metadata=md).result
             if a.name == aname]
    if found:
        aid = found[0].id
    else:
        aid = apps.Create(api.CreateApplicationRequest(application=api.Application(
            tenant_id=tid, name=aname, description="Capteurs d'ambiance de l'entrepôt")), metadata=md).id
        log("cree", objet="application", id=aid)

    for c in CONF["capteurs"]:
        if not exists(lambda: devices.Get(api.GetDeviceRequest(dev_eui=c["dev_eui"]), metadata=md)):
            devices.Create(api.CreateDeviceRequest(device=api.Device(
                dev_eui=c["dev_eui"], join_eui=c["join_eui"], name=c["nom"], application_id=aid,
                device_profile_id=pid, description=f"Capteur {c['lieu']}", tags={"lieu": c["lieu"]})), metadata=md)
            log("cree", objet="capteur", nom=c["nom"])
        if not exists(lambda: devices.GetKeys(api.GetDeviceKeysRequest(dev_eui=c["dev_eui"]), metadata=md)):
            # LoRaWAN 1.0.x : ChirpStack range l'AppKey du capteur dans le champ nwk_key
            devices.CreateKeys(api.CreateDeviceKeysRequest(device_keys=api.DeviceKeys(
                dev_eui=c["dev_eui"], nwk_key=c["app_key"], app_key="00" * 16)), metadata=md)
            log("cree", objet="cles_otaa", nom=c["nom"])

    log("termine", application=aid, topic=f"application/{aid}/device/+/event/up")


if __name__ == "__main__":
    main()

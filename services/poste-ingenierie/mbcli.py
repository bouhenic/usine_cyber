#!/usr/bin/env python3
"""mbcli — client Modbus TCP minimal du poste d'ingénierie.

  mbcli lire  ir 0 8          lire 8 input registers à partir de 0
  mbcli lire  di 0 8 | co 0 4 | hr 0 3
  mbcli ecrire hr 0 2         passer en manuel (FC06)
  mbcli ecrire co 1 1         ouvrir la vanne d'entrée (FC05)
Options : --hote 10.77.40.10 --port 502 --unite 1
"""
import argparse, asyncio, sys
sys.path.insert(0, "/opt/outils")
from modbus import ModbusClient, ModbusError

async def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("action", choices=["lire", "ecrire"])
    ap.add_argument("table", choices=["co", "di", "ir", "hr"])
    ap.add_argument("adresse", type=int)
    ap.add_argument("valeur", type=int, help="nombre de valeurs (lire) ou valeur (ecrire)")
    ap.add_argument("--hote", default="10.77.40.10")
    ap.add_argument("--port", type=int, default=502)
    ap.add_argument("--unite", type=int, default=1)
    a = ap.parse_args()
    c = ModbusClient(a.hote, a.port, a.unite, timeout=2)
    try:
        if a.action == "lire":
            f = {"co": c.read_coils, "di": c.read_discrete_inputs, "ir": c.read_input_registers, "hr": c.read_holding_registers}[a.table]
            for i, v in enumerate(await f(a.adresse, a.valeur)):
                print(f"{a.table.upper()} {a.adresse + i:>3} = {v}")
        else:
            if a.table == "co": await c.write_coil(a.adresse, a.valeur)
            elif a.table == "hr": await c.write_register(a.adresse, a.valeur)
            else: sys.exit("DI et IR sont en lecture seule")
            print("écriture acceptée par l'automate")
    except ModbusError as e:
        sys.exit(f"exception Modbus {e.code:02d} : {e}")
    except ConnectionError as e:
        sys.exit(str(e))
    finally:
        await c.close()

asyncio.run(main())

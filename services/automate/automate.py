"""
Automate virtuel (10.77.40.10) — programme de commande de l'usine d'embouteillage.

- Serveur Modbus TCP exposant le contrat §9 à la supervision (F03) et au poste
  d'ingénierie (F14).
- Client Modbus de la table d'E/S du procédé (F13), cycle de 100 ms.

Contrat §9 (offsets PDU à partir de zéro, Unit ID 1)
  Coils  0 pompe | 1 vanne d'entrée | 2 vanne de sortie | 3 convoyeur   (demandes, mode manuel)
  DI     0..3 états réels | 4 niveau haut B | 5 niveau bas A | 6 défaut actif | 7 arrêt d'urgence
  IR     0 niveau A | 1 niveau B | 2 température | 3 débit | 4-5 bouteilles | 6 alarmes | 7 état du cycle
  HR     0 mode (0 arrêt, 1 auto, 2 manuel) | 1 consigne niveau B (50..950) | 2 présence supervision
"""
import asyncio
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, "common"), os.path.join(HERE, "..", "..", "common")]
from modbus import (COILS, DISCRETE_INPUTS, HOLDING_REGISTERS, ILLEGAL_DATA_VALUE, INPUT_REGISTERS,
                    DataBank, ModbusClient, ModbusError, ModbusServer)

PORT = int(os.environ.get("MODBUS_PORT", "502"))
IO_HOST = os.environ.get("IO_HOST", "10.77.40.20")
IO_PORT = int(os.environ.get("IO_PORT", "502"))
CYCLE = 0.1
PRESENCE_TIMEOUT = float(os.environ.get("PRESENCE_TIMEOUT", "5"))  # s, mode manuel
IO_MAX_FAILS = 3

MODE_STOP, MODE_AUTO, MODE_MANUAL = 0, 1, 2
# IR 7 : état du cycle
ST_STOP, ST_AUTO, ST_MANUAL, ST_FALLBACK, ST_IO_FAULT = 0, 1, 2, 3, 4
# IR 6 : masque d'alarmes
AL_HIGH_B, AL_LOW_A, AL_IO_LOST, AL_PRESENCE, AL_PUMP_FAULT, AL_REFUSED = (1 << i for i in range(6))


def log(event, **data):
    print(json.dumps({"ts": time.time(), "src": "automate", "event": event, **data}), flush=True)


class Program:
    def __init__(self):
        self.bank = DataBank(coils=4, discrete_inputs=8, input_registers=8, holding_registers=3)
        self.bank.set(HOLDING_REGISTERS, 1, 600)          # consigne niveau B : 60,0 %
        self.bank.validator = self.validate
        self.bank.on_write = self.after_write
        self.io = ModbusClient(IO_HOST, IO_PORT, timeout=0.3)
        self.io_fails = 0
        self.outputs = [0, 0, 0, 0]
        self.presence_value = None
        self.presence_time = time.monotonic()
        self.presence_lost = False
        self.pump_cmd_since = None
        self.pump_fault = False
        self.refused_until = 0.0

    # -- règles d'écriture du contrat ------------------------------------
    def validate(self, table, address, values):
        if table != HOLDING_REGISTERS:
            return
        for i, v in enumerate(values):
            reg = address + i
            if reg == 0 and v not in (MODE_STOP, MODE_AUTO, MODE_MANUAL):
                raise ModbusError(ILLEGAL_DATA_VALUE, "mode inconnu")
            if reg == 1 and not 50 <= v <= 950:
                raise ModbusError(ILLEGAL_DATA_VALUE, "consigne hors bornes")

    def after_write(self, table, address, values, peer):
        log("ecriture", table=table, addr=address, values=values, peer=peer)
        mode = self.bank.get(HOLDING_REGISTERS, 0)
        if table == COILS and mode != MODE_MANUAL:
            # Accepté au niveau Modbus, ignoré par le programme : visible en alarme et en DI
            self.refused_until = time.monotonic() + 3
            log("commande_ignoree", raison="mode non manuel", peer=peer)
        if table == HOLDING_REGISTERS and address <= 0 < address + len(values):
            log("changement_mode", mode=mode, peer=peer)

    # -- cycle ------------------------------------------------------------
    async def read_io(self):
        try:
            di = await self.io.read_discrete_inputs(0, 6)
            ir = await self.io.read_input_registers(0, 6)
        except (ConnectionError, ModbusError) as e:
            self.io_fails += 1
            if self.io_fails == IO_MAX_FAILS:
                log("perte_es", detail=str(e))
            return None
        if self.io_fails >= IO_MAX_FAILS:
            log("retour_es")
        self.io_fails = 0
        return di, ir

    def compute(self, di, ir, now):
        b = self.bank
        mode = b.get(HOLDING_REGISTERS, 0)
        setpoint = b.get(HOLDING_REGISTERS, 1) / 10
        high_b, low_a = di[4], di[5]
        level_a, level_b = ir[0] / 10, ir[1] / 10

        # Chien de garde de la supervision (mode manuel uniquement)
        presence = b.get(HOLDING_REGISTERS, 2)
        if presence != self.presence_value:
            self.presence_value, self.presence_time = presence, now
            if self.presence_lost:
                log("retour_presence")
            self.presence_lost = False
        elif mode == MODE_MANUAL and now - self.presence_time > PRESENCE_TIMEOUT and not self.presence_lost:
            self.presence_lost = True
            for i in range(4):
                b.set(COILS, i, 0)
            log("perte_presence", delai=PRESENCE_TIMEOUT)

        out = [0, 0, 0, 0]
        if mode == MODE_AUTO:
            pump_on = self.outputs[0]
            if level_b < setpoint - 2:
                pump_on = 1
            elif level_b >= setpoint:
                pump_on = 0
            v_in = self.outputs[1]
            if level_a < 80:
                v_in = 1
            elif level_a > 95:
                v_in = 0
            filling = 1 if level_b > 10 else 0
            out = [pump_on, v_in, filling, filling]
        elif mode == MODE_MANUAL and not self.presence_lost:
            out = [b.get(COILS, i) for i in range(4)]

        # Interverrouillages locaux : pas de pompe à vide ni de débordement de B
        if low_a or high_b:
            out[0] = 0

        # Défaut pompe : commandée mais sans retour de marche depuis 3 s
        if out[0] and not di[0]:
            self.pump_cmd_since = self.pump_cmd_since or now
            if now - self.pump_cmd_since > 3 and not self.pump_fault:
                self.pump_fault = True
                log("defaut_pompe")
        else:
            self.pump_cmd_since = None
            if not out[0]:
                self.pump_fault = False

        if mode != MODE_MANUAL:
            for i in range(4):            # reprise sans à-coup en manuel
                b.set(COILS, i, out[i])
        return out, mode

    def publish(self, di, ir, mode, now):
        b = self.bank
        io_lost = self.io_fails >= IO_MAX_FAILS
        alarms = 0
        if di and di[4]:
            alarms |= AL_HIGH_B
        if di and di[5]:
            alarms |= AL_LOW_A
        if io_lost:
            alarms |= AL_IO_LOST
        if self.presence_lost:
            alarms |= AL_PRESENCE
        if self.pump_fault:
            alarms |= AL_PUMP_FAULT
        if now < self.refused_until:
            alarms |= AL_REFUSED
        if di:
            for i in range(6):
                b.set(DISCRETE_INPUTS, i, di[i])
            for i in range(6):
                b.set(INPUT_REGISTERS, i, ir[i])
        b.set(DISCRETE_INPUTS, 6, io_lost or self.pump_fault)
        b.set(DISCRETE_INPUTS, 7, 0)
        b.set(INPUT_REGISTERS, 6, alarms)
        if io_lost:
            state = ST_IO_FAULT
        elif mode == MODE_MANUAL and self.presence_lost:
            state = ST_FALLBACK
        else:
            state = {MODE_STOP: ST_STOP, MODE_AUTO: ST_AUTO, MODE_MANUAL: ST_MANUAL}[mode]
        b.set(INPUT_REGISTERS, 7, state)

    async def run(self):
        last_write = 0.0
        nxt = time.monotonic()
        while True:
            now = time.monotonic()
            io = await self.read_io()
            if io:
                di, ir = io
                out, mode = self.compute(di, ir, now)
                if out != self.outputs or now - last_write > 1.0:
                    try:
                        await self.io.write_coils(0, out)
                        self.outputs, last_write = out, now
                    except (ConnectionError, ModbusError):
                        self.io_fails += 1
                self.publish(di, ir, mode, now)
            else:
                # Repli : sorties considérées à zéro, programme en défaut E/S
                self.outputs = [0, 0, 0, 0]
                self.publish(None, None, self.bank.get(HOLDING_REGISTERS, 0), now)
            nxt += CYCLE
            await asyncio.sleep(max(0.0, nxt - time.monotonic()))
            if nxt < time.monotonic() - 1:
                nxt = time.monotonic()


async def main():
    prog = Program()

    def trace(peer, fc, address, count, result):
        # Les lectures périodiques ne sont pas journalisées ; écritures et refus le sont
        if fc in (5, 6, 15, 16) or result != "ok":
            log("requete_modbus", peer=peer, fc=fc, addr=address, count=count, result=result)

    server = ModbusServer(prog.bank, port=PORT, logger=trace)
    log("demarrage", port=PORT, io=f"{IO_HOST}:{IO_PORT}")
    await asyncio.gather(server.serve(), prog.run())


if __name__ == "__main__":
    asyncio.run(main())

"""
Procédé virtuel : usine d'embouteillage (10.77.40.20).

Modèle physique simplifié calculé toutes les 100 ms, exposé par un serveur
Modbus TCP « d'E/S ». L'automate (10.77.40.10) est son seul client prévu (F13).

Table d'E/S automate <-> procédé (distincte du contrat §9 de l'automate) :
  Coils    0 pompe | 1 vanne d'entrée | 2 vanne de sortie | 3 convoyeur  (sorties de l'automate)
  DI       0..3 retours d'état réels | 4 niveau haut B (>= 90 %) | 5 niveau bas A (<= 5 %)
  IR       0 niveau A | 1 niveau B (0..1000 = 0..100 %) | 2 température (1/10 °C, INT16)
           3 débit pompe (1/10 L/min) | 4-5 compteur bouteilles (UINT32, mot fort puis faible)
  HR       0 masque de pannes (enseignant) : bit0 pompe bloquée, bit1 mesure niveau B figée
"""
import asyncio
import json
import os
import random
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [os.path.join(HERE, "common"), os.path.join(HERE, "..", "..", "common")]
from modbus import COILS, DISCRETE_INPUTS, HOLDING_REGISTERS, INPUT_REGISTERS, DataBank, ModbusServer

PORT = int(os.environ.get("MODBUS_PORT", "502"))
SPEED = float(os.environ.get("SIM_SPEED", "4"))  # accélération du temps procédé (démo)
SEED = int(os.environ.get("SIM_SEED", "42"))
DT = 0.1  # pas de calcul réel (s)

# Paramètres pédagogiques (pas une physique réelle)
CAP_A, CAP_B = 1000.0, 400.0        # litres
Q_FEED = 45.0                        # L/min, alimentation de la cuve A (vanne d'entrée ouverte)
Q_PUMP = 40.0                        # L/min, débit nominal de la pompe A -> B
Q_FILL = 30.0                        # L/min, remplissage des bouteilles (vanne de sortie + convoyeur)
BOTTLE = 1.0                         # litre par bouteille
VALVE_TIME, PUMP_TIME = 1.5, 0.8     # s procédé pour changer d'état


def log(event, **data):
    print(json.dumps({"ts": time.time(), "src": "procede", "event": event, **data}), flush=True)


class Actuator:
    """Distingue l'état demandé (bobine) de l'état réel (retour), avec un temps de réponse."""

    def __init__(self, delay):
        self.delay, self.real, self._since = delay, 0, None

    def update(self, demanded, t, blocked=False):
        target = 0 if blocked else demanded
        if target == self.real:
            self._since = None
        elif self._since is None:
            self._since = t
        elif t - self._since >= self.delay:
            self.real, self._since = target, None
        return self.real


class Process:
    def __init__(self, bank):
        self.bank = bank
        self.rng = random.Random(SEED)
        self.t = 0.0                       # temps procédé (s)
        self.vol_a, self.vol_b = 600.0, 120.0
        self.filled = 0.0                  # litres mis en bouteille
        self.bottles = 0
        self.temp = 18.5
        self.flow = 0.0
        self.frozen_b = None
        self.pump, self.v_in = Actuator(PUMP_TIME), Actuator(VALVE_TIME)
        self.v_out, self.conv = Actuator(VALVE_TIME), Actuator(0.5)

    def step(self):
        dt = DT * SPEED
        self.t += dt
        b = self.bank
        faults = b.get(HOLDING_REGISTERS, 0)
        pump = self.pump.update(b.get(COILS, 0), self.t, blocked=bool(faults & 1))
        v_in = self.v_in.update(b.get(COILS, 1), self.t)
        v_out = self.v_out.update(b.get(COILS, 2), self.t)
        conv = self.conv.update(b.get(COILS, 3), self.t)

        # Débits (L/s)
        q_feed = Q_FEED / 60 if v_in else 0.0
        q_pump = Q_PUMP / 60 if pump and self.vol_a > 1.0 else 0.0   # à vide : pas de débit
        q_fill = Q_FILL / 60 if v_out and conv and self.vol_b > 1.0 else 0.0

        self.vol_a = min(CAP_A, max(0.0, self.vol_a + (q_feed - q_pump) * dt))
        self.vol_b = min(CAP_B, max(0.0, self.vol_b + (q_pump - q_fill) * dt))
        self.filled += q_fill * dt
        while self.filled >= BOTTLE:
            self.filled -= BOTTLE
            self.bottles = (self.bottles + 1) & 0xFFFFFFFF

        # Mesures avec bruit limité
        self.flow = q_pump * 60 + (self.rng.gauss(0, 0.3) if q_pump else 0.0)
        self.temp += (18.5 + (2.5 if pump else 0) - self.temp) * 0.002 * dt + self.rng.gauss(0, 0.01)
        level_a = 100 * self.vol_a / CAP_A
        level_b = 100 * self.vol_b / CAP_B
        if faults & 2:
            self.frozen_b = level_b if self.frozen_b is None else self.frozen_b
            level_b_meas = self.frozen_b
        else:
            self.frozen_b = None
            level_b_meas = level_b

        b.set(DISCRETE_INPUTS, 0, pump)
        b.set(DISCRETE_INPUTS, 1, v_in)
        b.set(DISCRETE_INPUTS, 2, v_out)
        b.set(DISCRETE_INPUTS, 3, conv)
        b.set(DISCRETE_INPUTS, 4, level_b >= 90)
        b.set(DISCRETE_INPUTS, 5, level_a <= 5)
        b.set(INPUT_REGISTERS, 0, round(level_a * 10))
        b.set(INPUT_REGISTERS, 1, round(level_b_meas * 10))
        b.set(INPUT_REGISTERS, 2, round(self.temp * 10) & 0xFFFF)
        b.set(INPUT_REGISTERS, 3, max(0, round(self.flow * 10)))
        b.set(INPUT_REGISTERS, 4, self.bottles >> 16)
        b.set(INPUT_REGISTERS, 5, self.bottles & 0xFFFF)


async def main():
    bank = DataBank(coils=4, discrete_inputs=6, input_registers=6, holding_registers=1)
    bank.on_write = lambda table, addr, values, peer: log("ecriture", table=table, addr=addr, values=values, peer=peer)
    proc = Process(bank)
    proc.step()
    server = ModbusServer(bank, port=PORT)
    log("demarrage", port=PORT, speed=SPEED, seed=SEED)

    async def loop():
        nxt = time.monotonic()
        while True:
            proc.step()
            nxt += DT
            await asyncio.sleep(max(0.0, nxt - time.monotonic()))

    await asyncio.gather(server.serve(), loop())


if __name__ == "__main__":
    asyncio.run(main())

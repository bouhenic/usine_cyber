"""
Bibliothèque Modbus TCP minimale (serveur + client) en asyncio pur.

Volontairement courte et lisible : les étudiants peuvent suivre une trame
de bout en bout. Fonctions supportées : 01, 02, 03, 04, 05, 06, 15, 16.

    Trame Modbus TCP = MBAP (7 octets) + PDU
    MBAP : transaction(2) | protocole(2) = 0 | longueur(2) | unit id(1)
    PDU  : code fonction(1) | données
"""
import asyncio
import struct

# Codes d'exception Modbus
ILLEGAL_FUNCTION = 0x01
ILLEGAL_DATA_ADDRESS = 0x02
ILLEGAL_DATA_VALUE = 0x03
SERVER_DEVICE_FAILURE = 0x04

EXCEPTION_NAMES = {
    ILLEGAL_FUNCTION: "fonction non supportée",
    ILLEGAL_DATA_ADDRESS: "adresse invalide",
    ILLEGAL_DATA_VALUE: "valeur invalide",
    SERVER_DEVICE_FAILURE: "défaut de l'équipement",
}

COILS, DISCRETE_INPUTS, INPUT_REGISTERS, HOLDING_REGISTERS = "co", "di", "ir", "hr"


class ModbusError(Exception):
    """Exception Modbus (côté serveur : à renvoyer ; côté client : reçue)."""

    def __init__(self, code, message=""):
        self.code = code
        super().__init__(message or EXCEPTION_NAMES.get(code, f"exception {code}"))


# --------------------------------------------------------------------------
# Serveur
# --------------------------------------------------------------------------
class DataBank:
    """Les quatre tables Modbus, adressées par offset PDU à partir de zéro."""

    def __init__(self, coils=0, discrete_inputs=0, input_registers=0, holding_registers=0):
        self.tables = {
            COILS: [0] * coils,
            DISCRETE_INPUTS: [0] * discrete_inputs,
            INPUT_REGISTERS: [0] * input_registers,
            HOLDING_REGISTERS: [0] * holding_registers,
        }
        # validator(table, address, values) -> lève ModbusError pour refuser
        self.validator = None
        # on_write(table, address, values, peer) appelé après une écriture acceptée
        self.on_write = None

    def read(self, table, address, count):
        data = self.tables[table]
        if address < 0 or address + count > len(data):
            raise ModbusError(ILLEGAL_DATA_ADDRESS)
        return list(data[address:address + count])

    def write(self, table, address, values, peer=None):
        data = self.tables[table]
        if address < 0 or address + len(values) > len(data):
            raise ModbusError(ILLEGAL_DATA_ADDRESS)
        if self.validator:
            self.validator(table, address, values)
        data[address:address + len(values)] = values
        if self.on_write:
            self.on_write(table, address, values, peer)

    # Accès direct par le programme (pas de validation, pas de journal)
    def set(self, table, address, value):
        self.tables[table][address] = int(value)

    def get(self, table, address):
        return self.tables[table][address]


def _pack_bits(bits):
    out = bytearray((len(bits) + 7) // 8)
    for i, b in enumerate(bits):
        if b:
            out[i // 8] |= 1 << (i % 8)
    return bytes(out)


def _unpack_bits(data, count):
    return [(data[i // 8] >> (i % 8)) & 1 for i in range(count)]


def _u16(v):
    return int(v) & 0xFFFF


class ModbusServer:
    def __init__(self, bank, host="0.0.0.0", port=502, unit_ids=(1, 255), logger=None):
        self.bank = bank
        self.host, self.port = host, port
        self.unit_ids = set(unit_ids)
        # logger(peer, fc, address, count, résultat) : pour la traçabilité
        self.logger = logger

    async def serve(self):
        server = await asyncio.start_server(self._client, self.host, self.port)
        async with server:
            await server.serve_forever()

    async def _client(self, reader, writer):
        peer = writer.get_extra_info("peername")
        peer = f"{peer[0]}:{peer[1]}" if peer else "?"
        try:
            while True:
                header = await reader.readexactly(7)
                tid, proto, length, unit = struct.unpack(">HHHB", header)
                if proto != 0 or not 2 <= length <= 254:
                    break  # trame invalide : on ferme la connexion
                pdu = await reader.readexactly(length - 1)
                response = self._handle(pdu, unit, peer)
                writer.write(struct.pack(">HHHB", tid, 0, len(response) + 1, unit) + response)
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    def _log(self, peer, fc, address, count, result):
        if self.logger:
            self.logger(peer, fc, address, count, result)

    def _handle(self, pdu, unit, peer):
        fc = pdu[0]
        address = count = None
        try:
            if self.unit_ids and unit not in self.unit_ids:
                raise ModbusError(0x0B, "unit id inconnu")
            if fc in (1, 2):
                address, count = struct.unpack(">HH", pdu[1:5])
                if not 1 <= count <= 2000:
                    raise ModbusError(ILLEGAL_DATA_VALUE)
                bits = self.bank.read(COILS if fc == 1 else DISCRETE_INPUTS, address, count)
                payload = _pack_bits(bits)
                resp = bytes([fc, len(payload)]) + payload
            elif fc in (3, 4):
                address, count = struct.unpack(">HH", pdu[1:5])
                if not 1 <= count <= 125:
                    raise ModbusError(ILLEGAL_DATA_VALUE)
                regs = self.bank.read(HOLDING_REGISTERS if fc == 3 else INPUT_REGISTERS, address, count)
                resp = bytes([fc, 2 * count]) + struct.pack(f">{count}H", *(_u16(r) for r in regs))
            elif fc == 5:
                address, value = struct.unpack(">HH", pdu[1:5])
                count = 1
                if value not in (0xFF00, 0x0000):
                    raise ModbusError(ILLEGAL_DATA_VALUE)
                self.bank.write(COILS, address, [1 if value == 0xFF00 else 0], peer)
                resp = pdu[:5]
            elif fc == 6:
                address, value = struct.unpack(">HH", pdu[1:5])
                count = 1
                self.bank.write(HOLDING_REGISTERS, address, [value], peer)
                resp = pdu[:5]
            elif fc == 15:
                address, count, nbytes = struct.unpack(">HHB", pdu[1:6])
                if not 1 <= count <= 1968 or nbytes != (count + 7) // 8:
                    raise ModbusError(ILLEGAL_DATA_VALUE)
                self.bank.write(COILS, address, _unpack_bits(pdu[6:6 + nbytes], count), peer)
                resp = bytes([fc]) + struct.pack(">HH", address, count)
            elif fc == 16:
                address, count, nbytes = struct.unpack(">HHB", pdu[1:6])
                if not 1 <= count <= 123 or nbytes != 2 * count:
                    raise ModbusError(ILLEGAL_DATA_VALUE)
                values = list(struct.unpack(f">{count}H", pdu[6:6 + nbytes]))
                self.bank.write(HOLDING_REGISTERS, address, values, peer)
                resp = bytes([fc]) + struct.pack(">HH", address, count)
            else:
                raise ModbusError(ILLEGAL_FUNCTION)
            self._log(peer, fc, address, count, "ok")
            return resp
        except ModbusError as e:
            self._log(peer, fc, address, count, f"exception {e.code:02d}")
            return bytes([(fc | 0x80) & 0xFF, e.code])
        except struct.error:
            self._log(peer, fc, address, count, "exception 03")
            return bytes([(fc | 0x80) & 0xFF, ILLEGAL_DATA_VALUE])


# --------------------------------------------------------------------------
# Client
# --------------------------------------------------------------------------
class ModbusClient:
    def __init__(self, host, port=502, unit=1, timeout=1.0):
        self.host, self.port, self.unit, self.timeout = host, port, unit, timeout
        self._reader = self._writer = None
        self._tid = 0
        self._lock = asyncio.Lock()

    @property
    def connected(self):
        return self._writer is not None and not self._writer.is_closing()

    async def connect(self):
        self._reader, self._writer = await asyncio.wait_for(
            asyncio.open_connection(self.host, self.port), self.timeout)

    async def close(self):
        if self._writer:
            self._writer.close()
        self._reader = self._writer = None

    async def _request(self, pdu):
        async with self._lock:
            try:
                if not self.connected:
                    await self.connect()
                self._tid = (self._tid + 1) & 0xFFFF
                self._writer.write(struct.pack(">HHHB", self._tid, 0, len(pdu) + 1, self.unit) + pdu)
                await self._writer.drain()
                header = await asyncio.wait_for(self._reader.readexactly(7), self.timeout)
                tid, _, length, _ = struct.unpack(">HHHB", header)
                resp = await asyncio.wait_for(self._reader.readexactly(length - 1), self.timeout)
            except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError) as e:
                await self.close()
                raise ConnectionError(f"pas de réponse de {self.host}:{self.port}") from e
            if tid != self._tid:
                await self.close()
                raise ConnectionError("identifiant de transaction inattendu")
            if resp[0] & 0x80:
                raise ModbusError(resp[1])
            return resp

    async def _read_bits(self, fc, address, count):
        resp = await self._request(struct.pack(">BHH", fc, address, count))
        return _unpack_bits(resp[2:], count)

    async def _read_regs(self, fc, address, count):
        resp = await self._request(struct.pack(">BHH", fc, address, count))
        return list(struct.unpack(f">{count}H", resp[2:2 + 2 * count]))

    async def read_coils(self, address, count):
        return await self._read_bits(1, address, count)

    async def read_discrete_inputs(self, address, count):
        return await self._read_bits(2, address, count)

    async def read_holding_registers(self, address, count):
        return await self._read_regs(3, address, count)

    async def read_input_registers(self, address, count):
        return await self._read_regs(4, address, count)

    async def write_coil(self, address, value):
        await self._request(struct.pack(">BHH", 5, address, 0xFF00 if value else 0))

    async def write_register(self, address, value):
        await self._request(struct.pack(">BHH", 6, address, _u16(value)))

    async def write_coils(self, address, values):
        data = _pack_bits(values)
        await self._request(struct.pack(">BHHB", 15, address, len(values), len(data)) + data)

    async def write_registers(self, address, values):
        await self._request(struct.pack(">BHHB", 16, address, len(values), 2 * len(values))
                            + struct.pack(f">{len(values)}H", *(_u16(v) for v in values)))


def to_int16(v):
    """Registre UINT16 -> INT16 signé."""
    return v - 0x10000 if v & 0x8000 else v


def to_uint32(high, low):
    """Deux registres (mot fort puis mot faible) -> UINT32."""
    return (high << 16) | low

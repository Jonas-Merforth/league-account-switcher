"""Offline reference for the 16.24 spectator scoreboard on macOS x86-64."""
import argparse
import json
import struct
from pathlib import Path

from inspect_keyframes import parse_blocks
from ff_oracle_16_20 import MachO as PinnedMachO
from inspect_macos_16_20 import MacOracle


class MachO(PinnedMachO):
    expected_version = "16.24.8469498"
    expected_sha256 = "f08d4c3c9c256ed7dca5bd9c0799d8c488b78cff235ed584943707140977bb8a"


class ScoreboardOracle(MacOracle):
    factory = 0x100f9b160
    parameter_table = 0x10211fcd0
    allocators = (0x10143f8d0, 0x101440840, 0x101463be0)
    aligned_allocator = None
    no_op = (0x100fac7f0, 0x10143e530, 0x101463c40, 0x10201b32a, 0x10201b5b8)
    bzero = 0x10201b31e
    guard_acquire = 0x10201b348
    guard_release = 0x10201b34e

    def __init__(self, binary):
        super().__init__(binary)
        # The generated spawn reader checks the initialized enum registry.
        registry = self.DATA + 0x3000
        self.uc.mem_write(0x1024b28a0, struct.pack("<Q", registry))
        self.uc.mem_write(registry + 0x70, b"\x01")
        self._table = bytes(self.uc.mem_read(self.parameter_table, 256))

    def spawn(self, obj):
        # Invert the four byte stores at the end of the +0x40 NetID reader.
        table = self._table
        def net_id_byte(value):
            value = (value + 0xdc) & 255
            value = ((value << 1) | (value >> 7)) & 255
            value = table[value]
            value = ((value >> 1) & 0x55) | ((value << 1) & 0xaa)
            value = ((value << 1) | (value >> 7)) & 255
            return table[value]
        entity = bytes(net_id_byte(v) for v in self.uc.mem_read(obj + 0x40, 4))
        return int.from_bytes(entity, "little"), self.vector(obj + 0x10).decode("ascii")


def inspect_frame(oracle, file):
    vectors, champions, turrets = {}, {}, {}
    for block in parse_blocks(file.read_bytes(), secondary_timestamp=True):
        if block.packet_id == 539:
            vector = oracle.vector(oracle.decode(block) + 0x10)
            assert len(vector) == 1260 and block.param not in vectors
            vectors[block.param] = vector.hex()
        elif block.packet_id == 110:
            entity, model = oracle.spawn(oracle.decode(block))
            assert entity not in champions
            champions[entity] = model
        elif block.packet_id == 52:
            obj = oracle.decode(block)
            name = oracle.vector(obj + 0x10).decode("ascii")
            state = oracle.uc.mem_read(obj + 0x29, 1)[0]
            assert state in (0x45, 0xb6) and block.param not in turrets
            turrets[block.param] = {"name": name, "destroyed": state == 0x45}
    assert len(vectors) == 10 and vectors.keys() == champions.keys()
    return {"build": oracle.binary.expected_version, "file": str(file), "vectors": vectors, "champions": champions, "turrets": turrets}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("captures", type=Path)
    args = parser.parse_args()
    oracle = ScoreboardOracle(MachO(args.binary))
    files = sorted(args.captures.glob("*/keyframe-*.bin"))
    if not files:
        parser.error("No keyframes found")
    print(json.dumps([inspect_frame(oracle, file) for file in files]))

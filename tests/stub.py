"""A stub of the GenLayer runtime, enough to run contracts/safeguard.py in plain Python.

CourtGuard and the tokens it names are served from memory; the judges are a function the test sets.
"""

import io
import json
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
CONTRACT = os.path.join(HERE, "..", "contracts", "safeguard.py")


class _Store:
    def __init__(self, kind): self.kind = kind
    def __class_getitem__(cls, item): return cls("map" if isinstance(item, tuple) else "list")
    def make(self): return {} if self.kind == "map" else []


class _Address:
    def __init__(self, h): self.as_hex = str(h.as_hex if isinstance(h, _Address) else h)


class _Return:
    def __init__(self, calldata): self.calldata = calldata


class RoundFailed(Exception):
    pass


class Chain:
    """CourtGuard's state, and the ERC-20 tokens the court may look up."""

    def __init__(self):
        self.cases = {}      # hash hex -> dict(safe, to, value, operation, nonce, data, purpose, verdict)
        self.policies = {}   # safe -> text
        self.tokens = {}     # address -> (symbol, decimals)
        self.emitted = []    # (hash hex, verdict code, reason hex)
        self.down = False

    def file(self, h, safe, to, value=0, operation=0, nonce=0, data=b"", purpose="", verdict=0):
        self.cases[h] = dict(safe=safe, to=to, value=value, operation=operation, nonce=nonce, data=data, purpose=purpose, verdict=verdict)


def make_interface(ch):
    def contract_interface(cls):
        name = cls.__name__

        class Proxy:
            def __init__(self, address):
                self.address = address.as_hex.lower() if isinstance(address, _Address) else str(address).lower()

            def view(self):
                if ch.down:
                    raise IOError("GenLayer Chain unreachable")
                addr = self.address
                if name == "Guard":
                    def caseCore(h):
                        c = ch.cases.get(bytes(h).hex())
                        if c is None:
                            return ("0x" + "0" * 40, "0x" + "0" * 40, 0, 0, 0, b"\0" * 32, 0, 0, False)
                        return (c["safe"], c["to"], c["value"], c["operation"], c["nonce"], b"\1" * 32, 1, c["verdict"], False)
                    return types.SimpleNamespace(
                        caseCore=caseCore,
                        caseData=lambda h: ch.cases[bytes(h).hex()]["data"],
                        casePurpose=lambda h: ch.cases[bytes(h).hex()]["purpose"],
                        policyText=lambda safe: ch.policies.get(safe.as_hex.lower() if isinstance(safe, _Address) else str(safe).lower(), ""))
                if name == "Token":
                    if addr not in ch.tokens:
                        def nope():
                            raise RuntimeError("execution reverted")
                        return types.SimpleNamespace(symbol=nope, decimals=nope)
                    sym, dec = ch.tokens[addr]
                    return types.SimpleNamespace(symbol=lambda: sym, decimals=lambda: dec)
                raise AssertionError(name)

            def emit(self, value=0):
                def rule(h, verdict, reason):
                    ch.emitted.append((bytes(h).hex(), int(verdict), bytes(reason).hex()))
                return types.SimpleNamespace(rule=rule)

        return Proxy
    return contract_interface


class _Nondet:
    def __init__(self):
        self.judge = None     # task -> reply text
        self.tasks = []

    def exec_prompt(self, task):
        self.tasks.append(task)
        return self.judge(task)


class _VM:
    Return = _Return

    def run_nondet(self, lead, agree):
        leader = lead()
        if not agree(_Return(leader)):
            raise RoundFailed("validators did not agree")
        return leader


def load():
    ch = Chain()
    gl = types.ModuleType("genlayer")
    gl.public = types.SimpleNamespace(write=lambda fn: fn, view=lambda fn: fn)
    gl.message = types.SimpleNamespace(sender_address=_Address("0x" + "1" * 40))
    gl.nondet = _Nondet()
    gl.vm = _VM()
    gl.storage = types.SimpleNamespace(TreeMap=_Store, DynArray=_Store)
    gl.contract = types.SimpleNamespace(Contract=object)
    gl.Address = _Address
    gl.u8 = gl.u64 = gl.u256 = int
    gl.evm = types.SimpleNamespace(contract_interface=make_interface(ch), bytes32=bytes)
    sys.modules["genlayer"] = gl
    module = types.ModuleType("safeguard_under_test")
    exec(compile(io.open(CONTRACT, encoding="utf-8").read(), CONTRACT, "exec"), module.__dict__)
    return module, gl, ch


def fresh(module, guard):
    c = module.Safeguard.__new__(module.Safeguard)
    for field, declared in module.Safeguard.__annotations__.items():
        if isinstance(declared, _Store):
            setattr(c, field, declared.make())
    c.__init__(guard)
    return c

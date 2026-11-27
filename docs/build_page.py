"""Builds docs/index.html from page_body.html, page_script.html and design.css, with the deployed addresses and the proof.

    python docs/build_page.py
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")


def read(*p):
    with open(os.path.join(*p), encoding="utf-8") as f:
        return f.read()


def maybe(*p):
    return json.loads(read(*p)) if os.path.exists(os.path.join(*p)) else None


dep = json.loads(read(ROOT, "deployment.json"))
proof = maybe(ROOT, "results", "proof.json") or {}
state = maybe(ROOT, "results", "state.json") or {}
# The demo's default vendor is the proof's vendor (ppub), so a visitor's policy names a real wallet.
VENDOR = "0x0b57877ec84D96b672CD47D8Ea4424283fDB9F6C"
keep = {"court": dep["court"]["address"], "guard": dep["courtguard"]["address"], "token": dep["testusd"]["address"], "vendor": VENDOR,
        "singletonL2": dep["safe"]["singletonL2"], "factory": dep["safe"]["factory"], "fallbackHandler": dep["safe"]["fallbackHandler"],
        "multiSendCallOnly": dep["safe"]["multiSendCallOnly"]}
drain = (proof.get("cases") or {}).get("B_DRAIN")
attack = {}
if proof.get("safe") and drain:
    attack = {"safe": proof["safe"], "owner": "0x80519c53f10D731e4FF83A7d9ACd69cF98da6258", "module": "0xBdB591cDdd787956a4fB17a8f4C325366525EfD2",
              "vendor": VENDOR, "drain": {"hash": drain["hash"], "nonce": drain["nonce"], "t": drain["t"]}}
page_proof = {"checks": [{"label": c["label"], "ok": c["ok"]} for c in proof.get("checks", [])], "attack": attack}
errors, seen = [], set()
for x in json.loads(read(ROOT, "evm", "abi", "CourtGuard.json")):
    if x.get("type") == "error" and x["name"] not in seen:
        seen.add(x["name"])
        errors.append(x)
script = read(HERE, "page_script.html").replace("__DEP__", json.dumps(keep)).replace("__PROOF__", json.dumps(page_proof)).replace("__ERRORS__", json.dumps(errors))
head = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Safeguard: a Safe that keeps its own policy</title>
<meta name="description" content="An open source GenLayer testnet demo: Internet Court as the transaction guard of a Safe 1.5.0. Every transaction is judged against the Safe's plain-language policy, and the Safe will not execute what the court refuses." />
<link rel="icon" href="logo.svg" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500..800&family=Inter+Tight:wght@400;500;600&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet" />
<style>
""" + read(HERE, "design.css") + """
</style>
</head>
"""
with open(os.path.join(HERE, "index.html"), "w", encoding="utf-8", newline="\n") as f:
    f.write(head + read(HERE, "page_body.html") + script)
print("docs/index.html written,", len(page_proof["checks"]), "checks, attacks", bool(attack))

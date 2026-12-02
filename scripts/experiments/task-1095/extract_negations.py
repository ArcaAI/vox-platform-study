"""TASK-1095 — extract each input's ``negation`` facts from the LOCAL dev DB fact ledger.

The captured plans carry no negation rows (the composer's Today block lists allergy / medication /
dose_change / vital only), so the ``ledger_first_plus_negations`` variant needs them from the
consultation's ``FACT_LEDGER`` context item. That row is Vault-Transit ciphertext (``vault:v1:…``):
this script decrypts it the way the gateway does — AppRole login with the app's own
``VAULT_ROLE_ID`` / ``VAULT_SECRET_ID`` from ``.env.dev``, ``transit/decrypt/<VAULT_TRANSIT_KEY_PHI>``,
then ``auth/token/revoke-self``. It READS only: one SELECT (``docker exec hope-postgres psql``), no
DB write, no Vault policy or key change.

Writes ``inputs/negations/<input id>.json`` = ``{source: "db", ledgerItemId, facts: [{factId,
statement, citations: ["S5", …]}]}`` (only negation facts, citations mapped to the plan's own
segment labels through ``coverage.sourceIds``). Synthetic test patients only.

Decrypting PHI-class data needs the owner's go-ahead (standing owner rule), so the script refuses
to decrypt unless ``--owner-approved`` is passed.

    ~/miniconda3/envs/arcaenv/bin/python extract_negations.py --owner-approved [--inputs all]
"""

from __future__ import annotations

import argparse
import base64
import json
import subprocess
import urllib.request
from pathlib import Path
from typing import Any

RIG = Path(__file__).resolve().parent
ENV_FILE = RIG.parents[2] / ".env.dev"


def _env(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def _vault(addr: str, path: str, body: dict[str, Any], token: str | None = None) -> dict[str, Any]:
    req = urllib.request.Request(
        f"{addr.rstrip('/')}/v1/{path}",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", **({"X-Vault-Token": token} if token else {})},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        raw = resp.read()
    return json.loads(raw) if raw else {}


def _ciphertext(consultation_id: str) -> tuple[str, str]:
    sql = (
        'select id, convert_from("encryptedContent", \'UTF8\') from core."ContextItem" '
        f"where type='FACT_LEDGER' and \"consultationId\"='{consultation_id}' "
        "and \"resourceStatus\"<>'DELETED' order by \"updatedAt\" desc limit 1"
    )
    out = subprocess.run(
        ["docker", "exec", "hope-postgres", "psql", "-U", "postgres", "-d", "hope", "-At", "-c", sql],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    item_id, cipher = out.split("|", 1)
    return item_id, cipher


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--inputs", default="all")
    ap.add_argument("--owner-approved", action="store_true")
    args = ap.parse_args()
    if not args.owner_approved:
        raise SystemExit("refusing to decrypt without --owner-approved (owner rule)")
    env = _env(ENV_FILE)
    addr = env["VAULT_ADDR"]
    mount = env.get("VAULT_TRANSIT_MOUNT", "transit")
    key = env["VAULT_TRANSIT_KEY_PHI"]
    manifest = json.loads((RIG / "inputs" / "manifest.json").read_text(encoding="utf-8"))["inputs"]
    wanted = [m for m in manifest if args.inputs == "all" or m["id"] in args.inputs.split(",")]
    login = _vault(
        addr,
        "auth/approle/login",
        {"role_id": env["VAULT_ROLE_ID"], "secret_id": env["VAULT_SECRET_ID"]},
    )
    token = login["auth"]["client_token"]
    try:
        for entry in wanted:
            envelope = json.loads((RIG / "inputs" / entry["file"]).read_text(encoding="utf-8"))
            plan = envelope["plan"]
            label_of = {v["id"]: k for k, v in plan["coverage"]["sourceIds"].items()}
            item_id, cipher = _ciphertext(entry["consultationId"])
            plain = _vault(addr, f"{mount}/decrypt/{key}", {"ciphertext": cipher}, token)
            ledger = json.loads(base64.b64decode(plain["data"]["plaintext"]))
            facts = [
                {
                    "factId": f["factId"],
                    "statement": f["statement"],
                    "citations": [label_of[c] for c in f["citations"] if c in label_of],
                }
                for f in ledger.get("facts", [])
                if f.get("kind") == "negation" and not f.get("supersededBy")
            ]
            out = RIG / "inputs" / "negations" / f"{entry['id']}.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(
                json.dumps({"source": "db", "ledgerItemId": item_id, "facts": facts}, indent=2)
                + "\n",
                encoding="utf-8",
            )
            print(f"{entry['id']}: {len(facts)} negation facts → {out.relative_to(RIG)}")
    finally:
        _vault(addr, "auth/token/revoke-self", {}, token)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

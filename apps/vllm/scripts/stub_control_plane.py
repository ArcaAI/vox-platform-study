#!/usr/bin/env python3
"""TASK-1164 lane G — EXPERIMENT-ONLY stand-in for the gateway's two internal routes.

Never shipped in the image (the Dockerfile copies ``apps/vllm/src`` only). It lets the vllm
shell run on a bare GPU host with no gateway, answering exactly what the shell asks for:

* ``GET {prefix}/internal/models/<slug>/serving-spec?service=vllm`` → one
  ``ResolvedServingSpec`` (``hope_vllm/spec.py``; shape pinned by
  ``tests/contracts/resolved-serving-spec.fixture.json``), or 404 for an unknown slug.
* ``GET {prefix}/internal/effective-config?service=vllm`` →
  ``{"settings": {"vllm.pools": {"value": {...}}, ...}}`` (the generic map
  ``core/control_plane.apply_control_plane`` reads).

Both require ``X-Service-Token`` equal to ``$INTERNAL_ACCESS_TOKEN`` (empty = no check) and the
serving-spec route requires ``X-Tenant-Id``, like the real gateway. The file is RE-READ on
every request, so a bench can edit pools / engine sizing between runs without a restart
(the shell still caches a spec for 60 s and the config for ~60 s).

Config file::

    {
      "specs": { "<slug>": { ...ResolvedServingSpec, camelCase... } },
      "settings": { "vllm.pools": { "default": { ... } } }
    }

Each spec is validated against ``hope_vllm.spec.ResolvedServingSpec`` when that package is
importable, so a typo fails here rather than as a 503 inside the shell.

Run::

    INTERNAL_ACCESS_TOKEN=dev python apps/vllm/scripts/stub_control_plane.py \\
        --config stub.json --port 18868
    # shell: VLLM_API_GATEWAY_URL=http://127.0.0.1:18868/api/v1
"""

from __future__ import annotations

import argparse
import hmac
import json
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

SPEC_RE = re.compile(r"^/internal/models/(?P<slug>[^/]+)/serving-spec$")


def load_config(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text())
    if not isinstance(data, dict) or not isinstance(data.get("specs"), dict):
        raise ValueError(f"{path}: expected an object with a 'specs' map")
    try:
        from hope_vllm.spec import ResolvedServingSpec
    except ImportError:  # validation is a convenience, not a requirement
        return data
    for slug, spec in data["specs"].items():
        parsed = ResolvedServingSpec.model_validate(spec)
        if parsed.slug != slug:
            raise ValueError(f"spec key {slug!r} != its slug {parsed.slug!r}")
    return data


def make_handler(config_path: Path, prefix: str, token: str) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "hope-vllm-stub/1"

        def log_message(self, fmt: str, *args: Any) -> None:  # quiet, one line per call
            print(f"stub {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}")

        def _send(self, status: int, body: Any) -> None:
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802 — http.server API
            if token and not hmac.compare_digest(self.headers.get("X-Service-Token", ""), token):
                self._send(401, {"message": "invalid service token"})
                return
            url = urlsplit(self.path)
            if not url.path.startswith(prefix):
                self._send(404, {"message": "not found"})
                return
            path = url.path[len(prefix) :]
            query = parse_qs(url.query)
            if query.get("service") != ["vllm"]:
                self._send(400, {"message": "service=vllm required"})
                return
            try:
                config = load_config(config_path)
            except Exception as exc:  # noqa: BLE001 — surface a broken file loudly
                self._send(500, {"message": f"stub config invalid: {exc}"})
                return

            if path == "/internal/effective-config":
                settings = config.get("settings", {})
                self._send(200, {"settings": {k: {"value": v} for k, v in settings.items()}})
                return
            match = SPEC_RE.match(path)
            if match:
                if not self.headers.get("X-Tenant-Id"):
                    self._send(400, {"message": "X-Tenant-Id required"})
                    return
                spec = config["specs"].get(unquote(match["slug"]))
                if spec is None:
                    self._send(404, {"message": "model not found"})
                else:
                    self._send(200, spec)
                return
            self._send(404, {"message": "not found"})

    return Handler


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--config", required=True, type=Path)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=18868)
    p.add_argument("--prefix", default="/api/v1", help="the gateway's global prefix")
    args = p.parse_args()
    load_config(args.config)  # fail fast on a bad file
    token = os.environ.get("INTERNAL_ACCESS_TOKEN", "")
    server = ThreadingHTTPServer(
        (args.host, args.port), make_handler(args.config, args.prefix.rstrip("/"), token)
    )
    print(f"stub control plane on http://{args.host}:{args.port}{args.prefix} ({args.config})")
    server.serve_forever()


if __name__ == "__main__":
    main()

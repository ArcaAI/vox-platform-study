"""TASK-1150 (C-4) — the egress guard on a TENANT row of the existing cloud adapters.

C-4: "Guard applies when ``funding == 'tenant'``, on every tenant row, including cloud vendors."
A tenant row's ``base_url`` / ``region`` is an address the platform did not choose; a platform row
is in-cluster or the vendor's own and stays exactly as it was.

* **Sarvam** takes a ``base_url`` and drives ``httpx``: its tenant rows go through
  ``make_guarded_transport('httpx', ...)``, one client per call, no redirects.
* **Azure** takes a ``region`` only and hands the connection to the vendor's native SDK, which
  opens its own sockets and cannot be given an ``httpx`` transport. What can be guarded is the
  one tenant-chosen string that builds its host: a region is accepted only as a single DNS label,
  so ``https://{region}.tts.speech.microsoft.com`` cannot be steered to another host.
"""

from __future__ import annotations

import base64

import httpx
import pytest

from tts.core.config import Settings
from tts.providers import sarvam as sarvam_mod
from tts.providers.base import AudioFormat, SynthesisRequest
from tts.providers.sarvam import SarvamSynthesisError
from tts.routing.router import _build_spec_engine
from tts.tests.fakes import candidate

_AUDIO = base64.b64encode(b"\x00\x01" * 4).decode()


def _settings() -> Settings:
    return Settings(_env_file=None)


def _sarvam(funding: str, base_url: str = "https://sarvam.tenant.example"):
    return candidate(
        "sarvam",
        source_uri="bulbul:v3",
        voice="ishita",
        base_url=base_url,
        timeout_s=30,
        funding=funding,
    )


def _req() -> SynthesisRequest:
    return SynthesisRequest(
        text="Hi.", provider_voice="ishita", locale="ml-IN", fmt=AudioFormat.PCM
    )


def _ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"audios": [_AUDIO]})


async def _run(engine) -> bytes:
    return b"".join([c.data async for c in engine.synthesize(_req())])


class TestSarvamTenantRow:
    async def test_a_tenant_row_goes_through_the_httpx_guard_with_its_allow_list(self, monkeypatch):
        calls: list[tuple] = []

        def fake(family, allowed_private_hosts=None, *args, **kwargs):
            calls.append((family, list(allowed_private_hosts or [])))
            return httpx.MockTransport(_ok)

        monkeypatch.setattr(sarvam_mod, "make_guarded_transport", fake)
        engine = _build_spec_engine(
            _settings(),
            _sarvam("tenant"),
            {"api_key": "k", "egress_allowed_private_hosts": "sarvam.tenant.example"},
        )
        assert engine is not None
        assert await _run(engine) == b"\x00\x01" * 4
        assert calls == [("httpx", ["sarvam.tenant.example"])]

    async def test_a_private_address_is_refused_before_anything_is_sent(self, monkeypatch):
        dialled: list[httpx.Request] = []
        monkeypatch.setattr(
            httpx, "AsyncHTTPTransport", lambda: httpx.MockTransport(lambda r: dialled.append(r))
        )
        monkeypatch.setattr(sarvam_mod, "_egress_resolver", lambda host: ["169.254.169.254"])

        engine = _build_spec_engine(_settings(), _sarvam("tenant"), {"api_key": "k"})
        assert engine is not None
        with pytest.raises(SarvamSynthesisError, match="egress"):
            await _run(engine)
        assert dialled == []

    async def test_a_redirect_is_refused(self, monkeypatch):
        monkeypatch.setattr(
            httpx,
            "AsyncHTTPTransport",
            lambda: httpx.MockTransport(
                lambda r: httpx.Response(307, headers={"location": "http://10.0.0.1/"})
            ),
        )
        monkeypatch.setattr(sarvam_mod, "_egress_resolver", lambda host: ["93.184.216.34"])
        engine = _build_spec_engine(_settings(), _sarvam("tenant"), {"api_key": "k"})
        assert engine is not None
        with pytest.raises(SarvamSynthesisError, match="redirect"):
            await _run(engine)

    async def test_a_platform_row_is_not_guarded(self, monkeypatch):
        def explode(*_a, **_k):
            raise AssertionError("a platform row must not be put behind the tenant guard")

        monkeypatch.setattr(sarvam_mod, "make_guarded_transport", explode)
        real_client = httpx.AsyncClient
        monkeypatch.setattr(
            sarvam_mod.httpx,
            "AsyncClient",
            lambda **kw: real_client(transport=httpx.MockTransport(_ok), **kw),
        )
        engine = _build_spec_engine(
            _settings(), _sarvam("platform", "https://api.sarvam.ai"), {"api_key": "k"}
        )
        assert engine is not None
        assert await _run(engine) == b"\x00\x01" * 4

    def test_the_credential_is_still_not_printed(self):
        engine = _build_spec_engine(_settings(), _sarvam("tenant"), {"api_key": "super-secret"})
        assert engine is not None and "super-secret" not in repr(engine)


def _azure(funding: str, region: str):
    return candidate(
        "azure",
        source_uri="azure://neural-voices",
        voice="af_heart",
        region=region,
        funding=funding,
    )


class TestAzureTenantRegion:
    @pytest.mark.parametrize("region", ["eastus", "centralindia", "uk-south", "eastus2"])
    def test_a_region_that_is_one_dns_label_is_accepted(self, region):
        engine = _build_spec_engine(_settings(), _azure("tenant", region), {"api_key": "k"})
        assert engine is not None and engine.is_configured is True

    @pytest.mark.parametrize(
        "region",
        [
            "169.254.169.254/latest?",
            "eastus.evil.example",
            "eastus@evil.example",
            "eastus/",
            "east us",
            "-eastus",
            "EASTUS#",
            "",
            "eastus\n",
        ],
    )
    def test_a_region_that_could_steer_the_host_is_refused_on_a_tenant_row(self, region):
        assert _build_spec_engine(_settings(), _azure("tenant", region), {"api_key": "k"}) is None

    def test_an_injected_region_is_judged_the_same_way(self):
        cand = _azure("tenant", "eastus")
        assert _build_spec_engine(_settings(), cand, {"api_key": "k", "region": "x.evil"}) is None

    def test_a_platform_row_is_exactly_as_before(self):
        engine = _build_spec_engine(
            _settings(), _azure("platform", "weird.region"), {"api_key": "k"}
        )
        assert engine is not None

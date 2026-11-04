"""TASK-1150 — the shared Python egress guard.

``public_only`` is the mode that needs no allow-list. These vectors are the SAME array the
TypeScript guard reads (``tests/fixtures/egress-vectors.json#publicOnlyVectors``), and the
``vectors`` array below is the MCP contract, re-run here because the rule now lives in this
package and the harness module is only a re-export.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from hope_runtime_models.egress import (
    EgressBlocked,
    EgressDecision,
    default_resolver,
    evaluate_egress,
    is_blocked_address,
)

_FIXTURE = json.loads(
    (Path(__file__).resolve().parents[3] / "tests/fixtures/egress-vectors.json").read_text()
)
_DNS: dict[str, list[str]] = _FIXTURE["dns"]
_PUBLIC_ONLY: list[dict] = _FIXTURE["publicOnlyVectors"]
_ALLOW_LIST: list[dict] = _FIXTURE["vectors"]


def _stub_resolver(hostname: str) -> list[str]:
    return list(_DNS.get(hostname.lower(), []))


@pytest.mark.parametrize("vector", _PUBLIC_ONLY, ids=[v["id"] for v in _PUBLIC_ONLY])
def test_public_only_vector(vector: dict) -> None:
    decision = evaluate_egress(
        vector["url"],
        vector.get("allowedHosts"),
        _stub_resolver,
        mode=vector.get("mode", "public_only"),
        allowed_private_hosts=vector.get("allowedPrivateHosts"),
    )
    expected_allow = vector["expect"] == "allow"
    assert decision.allowed is expected_allow, f"{vector['id']}: {vector.get('note', '')}"
    if expected_allow:
        assert decision.reason is None
        assert list(decision.pinned) == vector["pinned"], vector["id"]
    else:
        assert decision.reason == vector["reason"], vector["id"]


def test_the_public_only_array_is_not_silently_empty() -> None:
    assert len(_PUBLIC_ONLY) >= 46


@pytest.mark.parametrize("vector", _ALLOW_LIST, ids=[v["id"] for v in _ALLOW_LIST])
def test_allow_list_contract_holds_in_the_shared_package(vector: dict) -> None:
    decision = evaluate_egress(
        vector["url"], vector.get("allowedHosts", _FIXTURE["defaultAllowedHosts"]), _stub_resolver
    )
    assert decision.allowed is (vector["expect"] == "allow"), vector["id"]
    if vector["expect"] == "deny":
        assert decision.reason == vector["reason"], vector["id"]


def test_allow_list_is_the_default_mode() -> None:
    decision = evaluate_egress("https://api.tenant.example.com/v1", None, _stub_resolver)
    assert decision.reason == "allowlist_unavailable"


def test_a_literal_address_never_reaches_the_resolver() -> None:
    def boom(_hostname: str) -> list[str]:
        raise AssertionError("a literal needs no lookup")

    decision = evaluate_egress("https://198.51.100.40/v1", None, boom, mode="public_only")
    assert decision.allowed is True


def test_a_resolver_failure_denies() -> None:
    def boom(_hostname: str) -> list[str]:
        raise OSError("SERVFAIL")

    decision = evaluate_egress("https://api.tenant.example.com/v1", None, boom, mode="public_only")
    assert (decision.allowed, decision.reason) == (False, "unresolvable")
    assert decision.host == "api.tenant.example.com"


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example.com/v1?token=SUPERSECRET",
        "http://evil.example.com/v1?token=SUPERSECRET",
        "https://nx.example.com/v1?token=SUPERSECRET",
    ],
)
def test_a_denial_names_the_host_and_never_the_url(url: str) -> None:
    decision = evaluate_egress(url, None, _stub_resolver, mode="public_only")
    assert decision.allowed is False
    assert "SUPERSECRET" not in (decision.detail or "")
    assert "token=" not in (decision.detail or "")
    assert decision.host in (decision.detail or "")


def test_the_frozen_names_are_importable_with_the_frozen_parameters() -> None:
    """Other lanes (stt, tts) build against exactly this surface."""
    import inspect

    assert list(inspect.signature(evaluate_egress).parameters) == [
        "raw_url",
        "allowed_hosts",
        "resolver",
        "mode",
        "allowed_private_hosts",
    ]
    assert inspect.signature(evaluate_egress).parameters["resolver"].default is default_resolver
    blocked = EgressBlocked(EgressDecision(allowed=False, host="h", reason="r", detail="d"))
    assert (blocked.host, blocked.reason, str(blocked)) == ("h", "r", "d")
    assert is_blocked_address("169.254.169.254") is True

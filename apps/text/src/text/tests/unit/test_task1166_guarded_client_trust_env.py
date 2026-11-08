"""TASK-1166 follow-up — a tenant endpoint's HTTP client never trusts the host environment.

`trust_env=True` (httpx's default) reads `.netrc` credentials and proxy variables from the
process. For a tenant endpoint that would send a platform credential to a host the tenant chose,
or route around the egress guard through a proxy. Pooled (platform) clients keep the default.
"""

from __future__ import annotations

import pytest

from text.providers.pool import TransportFamily, guarded_http_client, pooled_http_client


@pytest.mark.parametrize("family", list(TransportFamily))
def test_guarded_tenant_client_does_not_trust_the_environment(family: TransportFamily) -> None:
    client = guarded_http_client("openai-compatible", timeout_s=7, family=family)
    assert client.trust_env is False


def test_pooled_platform_client_keeps_the_default() -> None:
    client = pooled_http_client("openai-compatible", timeout_s=7)
    assert client.trust_env is True

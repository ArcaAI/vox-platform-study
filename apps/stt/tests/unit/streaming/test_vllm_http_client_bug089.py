"""BUG-089: a vLLM request must not rebuild the TLS context on the event loop.

``httpx.AsyncClient()`` loads the CA bundle synchronously, about 4.5 ms measured, and the
client is built per request, even for a plain-HTTP base URL. The connection stays per
request on purpose: the ``draining`` retry relies on reaching a sibling replica.
"""

from __future__ import annotations

import ssl
from unittest.mock import patch

from stt.streaming import vllm_asr


def test_clients_share_one_tls_context() -> None:
    vllm_asr._tls_context.cache_clear()

    with patch("ssl.create_default_context", wraps=ssl.create_default_context) as build:
        for _ in range(3):
            vllm_asr._http_client(30.0)

    assert build.call_count == 1


def test_the_shared_context_still_verifies_certificates() -> None:
    context = vllm_asr._tls_context()

    assert context.verify_mode == ssl.CERT_REQUIRED
    assert context.check_hostname is True


def test_each_request_keeps_its_own_client_and_timeout() -> None:
    first, second = vllm_asr._http_client(30.0), vllm_asr._http_client(5.0)

    assert first is not second
    assert second.timeout.read == 5.0

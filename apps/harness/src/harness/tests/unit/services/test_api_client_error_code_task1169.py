"""TASK-1169 AC-7 — ``ApiServiceError.code`` carries the gateway's named refusal.

The gateway answers a ``PlatformDefaultsOffException`` as 503 with the unified error envelope,
whose top-level ``code`` is ``PLATFORM_DEFAULTS_OFF`` (``apps/api/src/filters/error-envelope.ts``:
a domain body keeps its own code). The harness used to keep only the status line, so the node
could not tell this refusal from any other outage. Any other status or body leaves ``code=None``.
"""

from __future__ import annotations

import httpx
import pytest

from harness.services.api_client import ApiClient, ApiClientError, ApiServiceError

_PDO_BODY = {
    "statusCode": 503,
    "code": "PLATFORM_DEFAULTS_OFF",
    "reason": "platform-defaults-off",
    "taskKey": "text.generation",
    "message": "No model could serve agent 'x' for text.generation ...",
}


def _client(response: httpx.Response) -> ApiClient:
    return ApiClient(
        "http://api:8868",
        internal_prefix="/internal/harness",
        service_token="svc-token",
        transport=httpx.MockTransport(lambda _request: response),
    )


@pytest.mark.asyncio
async def test_resolve_reads_the_platform_defaults_off_code() -> None:
    client = _client(httpx.Response(503, json=_PDO_BODY))

    with pytest.raises(ApiServiceError) as excinfo:
        await client.resolve_agent(slug="clinic-summarizer", tenant_id="t-1")

    assert excinfo.value.code == "PLATFORM_DEFAULTS_OFF"


@pytest.mark.asyncio
async def test_speech_synthesis_reads_the_platform_defaults_off_code() -> None:
    client = _client(httpx.Response(503, json=_PDO_BODY))

    with pytest.raises(ApiServiceError) as excinfo:
        await client.synthesize_speech(tenant_id="t-1", text="hello", voice="v-1")

    assert excinfo.value.code == "PLATFORM_DEFAULTS_OFF"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(503, text="upstream down"),
        httpx.Response(503, json=["not", "an", "object"]),
        httpx.Response(503, json={"code": 42}),
    ],
    ids=["text-body", "list-body", "non-string-code"],
)
async def test_an_unreadable_body_leaves_no_code(response: httpx.Response) -> None:
    with pytest.raises(ApiServiceError) as excinfo:
        await _client(response).resolve_agent(slug="s", tenant_id="t-1")

    assert excinfo.value.code is None


@pytest.mark.asyncio
async def test_a_client_error_keeps_its_status_and_reads_its_code() -> None:
    client = _client(httpx.Response(404, json={"statusCode": 404, "code": "NOT_FOUND"}))

    with pytest.raises(ApiClientError) as excinfo:
        await client.resolve_agent(slug="s", tenant_id="t-1")

    assert excinfo.value.status_code == 404
    assert excinfo.value.code == "NOT_FOUND"


@pytest.mark.asyncio
async def test_a_transport_failure_has_no_code() -> None:
    def _refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    client = ApiClient("http://api:8868", transport=httpx.MockTransport(_refuse))

    with pytest.raises(ApiServiceError) as excinfo:
        await client.resolve_agent(slug="s", tenant_id="t-1")

    assert excinfo.value.code is None


def test_constructing_the_errors_without_a_code_still_works() -> None:
    assert ApiServiceError("boom").code is None
    assert ApiClientError("boom", status_code=409).code is None

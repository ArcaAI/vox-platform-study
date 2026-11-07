"""TASK-1164: ``POST /api/v1/engines/warm`` tells a permanent build refusal from an outage.

A model whose weights can never be built (its family does not fit its checkpoint) is a
fact about the MODEL: 409 with the refusal's own code, like ``/v1/audio/transcriptions``
answers 409 ``model_not_servable`` for the same spec. A 503 would tell the caller to retry
something that will never succeed. Transient refusals (loading, unloading, pool busy, a
failed build) stay 503.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient

from hope_vllm.core.config import Settings
from hope_vllm.engine.base import EngineBuildRefused
from hope_vllm.engine.pool import NOT_SERVABLE_BUILD_CODES
from hope_vllm.main import create_app
from hope_vllm.tests.conftest import HEADERS, SLUG
from hope_vllm.tests.fakes import FakeEngineFactory, FakeSpecResolver


async def _warm(
    settings: Settings, factory: FakeEngineFactory
) -> tuple[int, dict[str, Any], dict[str, str]]:
    app = create_app(settings, engine_factory=factory, serving_spec_client=FakeSpecResolver())
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
            response = await client.post(
                "/api/v1/engines/warm", json={"model": SLUG}, headers=HEADERS
            )
    return response.status_code, response.json(), dict(response.headers)


def test_the_permanent_build_refusals_are_the_model_facts() -> None:
    assert NOT_SERVABLE_BUILD_CODES == frozenset({"FAMILY_UNSUPPORTED", "SAMPLE_RATE_UNSUPPORTED"})


@pytest.mark.parametrize("code", sorted(NOT_SERVABLE_BUILD_CODES))
async def test_a_model_that_can_never_be_built_is_409_with_its_code(
    settings: Settings, code: str
) -> None:
    factory = FakeEngineFactory(fail_with=EngineBuildRefused(code, f"{SLUG}: {code}"))

    status, body, headers = await _warm(settings, factory)

    assert status == 409
    assert body["detail"]["code"] == code
    assert "Retry-After" not in headers


async def test_a_transient_build_failure_stays_503(settings: Settings) -> None:
    factory = FakeEngineFactory(fail_with=RuntimeError("CUDA out of memory"))

    status, body, _ = await _warm(settings, factory)

    assert status == 503
    assert body["detail"]["code"] == "ENGINE_LOAD_FAILED"


async def test_a_named_build_refusal_that_is_not_a_model_fact_stays_503(
    settings: Settings,
) -> None:
    """Same split as the OpenAI route: only the listed codes are 409."""
    factory = FakeEngineFactory(
        fail_with=EngineBuildRefused("QUANTIZATION_UNSUPPORTED_ON_GPU", "fp8 on sm_86")
    )

    status, body, _ = await _warm(settings, factory)

    assert status == 503
    assert body["detail"]["code"] == "QUANTIZATION_UNSUPPORTED_ON_GPU"

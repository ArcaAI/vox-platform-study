"""TASK-1164 AC-4: ``POST /api/v1/engines/unload`` and the declarative evict through the app.

The route is the IMPERATIVE single-replica form (dev, a bare VM): through a k8s Service it
lands on one random pod, which is why the cluster path is the declarative ``evict``
(OD-2). House error shape, ``X-Tenant-Id`` mandatory, same auth as ``/engines/warm``.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
from httpx import ASGITransport, AsyncClient

from hope_vllm.core.config import Settings
from hope_vllm.core.effective_config import EffectiveConfigClient, refresh_control_plane
from hope_vllm.main import create_app
from hope_vllm.tests.conftest import (
    HEADERS,
    RUNTIME_KEY,
    SLUG,
    serving_spec_payload,
    transcription_form,
)
from hope_vllm.tests.fakes import FakeEngineFactory, FakeSpecResolver


async def warm(client: AsyncClient, slug: str = SLUG) -> None:
    response = await client.post("/api/v1/engines/warm", json={"model": slug}, headers=HEADERS)
    assert response.status_code == 200, response.text


async def test_unload_requires_the_tenant_header(client: AsyncClient) -> None:
    response = await client.post("/api/v1/engines/unload", json={"model": SLUG})
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "TENANT_ID_REQUIRED"


async def test_unload_of_a_model_that_is_not_resident_is_404(client: AsyncClient) -> None:
    response = await client.post("/api/v1/engines/unload", json={"model": SLUG}, headers=HEADERS)
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "ENGINE_NOT_RESIDENT"


async def test_unload_drains_shuts_down_and_drops_the_model_from_v1_models(
    client: AsyncClient, factory: FakeEngineFactory
) -> None:
    await warm(client)
    assert [m["id"] for m in (await client.get("/v1/models", headers=HEADERS)).json()["data"]] == [
        SLUG
    ]

    response = await client.post("/api/v1/engines/unload", json={"model": SLUG}, headers=HEADERS)

    assert response.status_code == 200, response.text
    assert response.json() == {"model": SLUG, "unloaded": [RUNTIME_KEY], "drained": True}
    assert factory.engines[RUNTIME_KEY].shut_down is True
    assert (await client.get("/v1/models", headers=HEADERS)).json()["data"] == []


async def test_unload_rejects_unknown_fields(client: AsyncClient) -> None:
    response = await client.post(
        "/api/v1/engines/unload", json={"model": SLUG, "now": True}, headers=HEADERS
    )
    assert response.status_code == 422


async def test_a_pinned_model_is_refused_409_unless_forced(settings: Settings) -> None:
    pool = {"acceptedKinds": ["asr"], "pins": [SLUG], "vramBudgetGiB": 6, "maxResidentEngines": 1}
    assert apply_pools(settings, pool) == ["vllm.pools"]
    factory = FakeEngineFactory()
    app = create_app(settings, engine_factory=factory, serving_spec_client=FakeSpecResolver())
    async with app.router.lifespan_context(app):
        await app.state.pins_task
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
            refused = await client.post(
                "/api/v1/engines/unload", json={"model": SLUG}, headers=HEADERS
            )
            assert refused.status_code == 409
            assert refused.json()["detail"]["code"] == "ENGINE_PINNED"
            assert factory.engines[RUNTIME_KEY].shut_down is False

            forced = await client.post(
                "/api/v1/engines/unload", json={"model": SLUG, "force": True}, headers=HEADERS
            )
            assert forced.status_code == 200
            assert factory.engines[RUNTIME_KEY].shut_down is True


async def test_a_transcription_for_a_model_being_unloaded_is_503_model_unloading(
    settings: Settings,
) -> None:
    factory = FakeEngineFactory(engine_delay_s=0.3)
    app = create_app(settings, engine_factory=factory, serving_spec_client=FakeSpecResolver())
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
            data, files = transcription_form()
            first = asyncio.create_task(
                client.post("/v1/audio/transcriptions", data=data, files=files, headers=HEADERS)
            )
            await asyncio.sleep(0.1)  # decoding
            unload = asyncio.create_task(
                client.post("/api/v1/engines/unload", json={"model": SLUG}, headers=HEADERS)
            )
            await asyncio.sleep(0.05)

            refused = await client.post(
                "/v1/audio/transcriptions", data=data, files=files, headers=HEADERS
            )
            assert refused.status_code == 503
            assert refused.json()["error"]["code"] == "model_unloading"
            assert refused.json()["error"]["type"] == "server_error"
            assert refused.headers["Retry-After"]

            assert (await first).status_code == 200  # drained, not cut
            assert (await unload).json()["drained"] is True


async def test_warm_of_an_evicted_slug_is_503_model_unloading(settings: Settings) -> None:
    pool = {
        "acceptedKinds": ["asr"],
        "pins": [],
        "evict": [SLUG],
        "vramBudgetGiB": 6,
        "maxResidentEngines": 1,
    }
    assert apply_pools(settings, pool) == ["vllm.pools"]
    factory = FakeEngineFactory()
    app = create_app(settings, engine_factory=factory, serving_spec_client=FakeSpecResolver())
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
            response = await client.post(
                "/api/v1/engines/warm", json={"model": SLUG}, headers=HEADERS
            )
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "MODEL_UNLOADING"
    assert response.headers["Retry-After"]
    assert factory.builds == []


async def test_a_control_plane_refresh_that_evicts_a_slug_unloads_it(settings: Settings) -> None:
    """OD-2: the replica converges on the platform's `evict` — no per-pod call needed."""
    pool: dict[str, Any] = {
        "acceptedKinds": ["asr"],
        "pins": [],
        "vramBudgetGiB": 6,
        "maxResidentEngines": 1,
    }

    async def gateway(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"settings": {"vllm.pools": {"value": {"default": pool}}}})

    now = {"t": 1000.0}
    config_client = EffectiveConfigClient(
        base_url="http://gw.test/api/v1",
        token="t",
        transport=httpx.MockTransport(gateway),
        time_func=lambda: now["t"],
    )
    factory = FakeEngineFactory()
    resolver = FakeSpecResolver()
    resolver.specs[SLUG] = serving_spec_payload()
    app = create_app(
        settings,
        engine_factory=factory,
        serving_spec_client=resolver,
        effective_config_client=config_client,
    )
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
            await warm(client)

        pool["evict"] = [SLUG]
        now["t"] += 120
        await refresh_control_plane(app.state)
        await app.state.pins_refresh

        assert app.state.engine_pool.snapshot()["loaded"] == []
        assert factory.engines[RUNTIME_KEY].shut_down is True


def apply_pools(settings: Settings, pool: dict[str, Any]) -> list[str]:
    from hope_vllm.core.control_plane import apply_control_plane

    return apply_control_plane(settings, {"settings": {"vllm.pools": {"value": {"default": pool}}}})

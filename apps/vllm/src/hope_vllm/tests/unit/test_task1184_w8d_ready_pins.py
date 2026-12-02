"""TASK-1184 W8 lane D: /health/ready is 503 while PINNED engines warm; unpinned stays lazy."""

from __future__ import annotations

import asyncio

from httpx import ASGITransport, AsyncClient

from hope_vllm.core.config import Settings
from hope_vllm.main import create_app
from hope_vllm.tests.fakes import FakeEngineFactory
from hope_vllm.tests.unit.test_pool_lifecycle import FakeSpecResolver, with_pins


async def test_ready_is_503_while_pins_warm_then_ready(settings: Settings) -> None:
    app = create_app(
        with_pins(settings, "pin-a"),
        engine_factory=FakeEngineFactory(build_delay_s=0.2),
        serving_spec_client=FakeSpecResolver(),
    )
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            warming = await client.get("/api/v1/health/ready")
            assert warming.status_code == 503
            assert warming.json()["status"] == "warming"
            assert (await client.get("/api/v1/health/live")).status_code == 200
            await app.state.pins_task
            assert (await client.get("/api/v1/health/ready")).status_code == 200


async def test_unpinned_pool_is_ready_with_no_engine(settings: Settings) -> None:
    app = create_app(
        settings, engine_factory=FakeEngineFactory(), serving_spec_client=FakeSpecResolver()
    )
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            await asyncio.sleep(0)
            response = await client.get("/api/v1/health/ready")
    assert response.status_code == 200
    assert response.json()["status"] == "degraded"

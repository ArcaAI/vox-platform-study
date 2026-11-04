"""TASK-1150 AC-18 — one dead endpoint blocks nobody else.

Breaker, rate limiter, queue and semaphore are keyed by `connection_id` for a tenant-funded
request and by provider name for everything else, so platform behaviour and the effective-config
refresh stay byte-identical. Provider failures are simulated; nothing is dialled.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from prometheus_client import REGISTRY, generate_latest

from text.core.config import Settings
from text.core.metrics import CIRCUIT_BREAKER_STATE
from text.core.runtime_defaults import (
    LIVE_LANE,
    LM_STUDIO_PROVIDER,
    PROVIDER_MAX_CONCURRENT_FLOOR,
    USER_LANE_FLOOR,
)
from text.models.requests import GenerateRequest, ProviderOverride
from text.models.task import TaskState, TaskStatus
from text.providers.base import ProviderRegistry
from text.routing.streaming import _run_streaming_generation
from text.services.circuit_breaker import CircuitBreaker, CircuitState
from text.services.connection_limiters import ConnectionLimiters, limiters_for
from text.services.provider_queue import ProviderQueue
from text.services.rate_limiter import RateLimitTracker
from text.services.resizable_semaphore import ResizableSemaphore
from text.services.runtime_limits import apply_lane_budgets, apply_provider_limits

PROVIDER = "openai"
CONN_A = "11111111-1111-1111-1111-111111111111"
CONN_B = "22222222-2222-2222-2222-222222222222"


def _tenant(connection_id: str | None, **fields: Any) -> ProviderOverride:
    return ProviderOverride(api_key="k", funding="tenant", connection_id=connection_id, **fields)


def _platform(connection_id: str | None = None) -> ProviderOverride:
    return ProviderOverride(api_key="k", funding="platform", connection_id=connection_id)


def _dicts() -> dict[str, Any]:
    return {
        "rate_limiters": {PROVIDER: RateLimitTracker(rpm_limit=0, tpm_limit=0)},
        "queues": {PROVIDER: ProviderQueue(max_size=1)},
        "breakers": {PROVIDER: CircuitBreaker(failure_threshold=1, recovery_timeout=30.0)},
        "semaphores": {PROVIDER: ResizableSemaphore(9)},
    }


class TestWhichLimitersARequestGets:
    def _state(self) -> SimpleNamespace:
        return SimpleNamespace()

    def test_a_tenant_connection_gets_its_own(self) -> None:
        dicts, state = _dicts(), self._state()
        a = limiters_for(state, PROVIDER, _tenant(CONN_A), **dicts)
        b = limiters_for(state, PROVIDER, _tenant(CONN_B), **dicts)

        assert a.tenant_scoped and b.tenant_scoped
        for field in ("breaker", "rate_limiter", "queue", "semaphore"):
            assert getattr(a, field) is not getattr(b, field), field
            assert (
                getattr(a, field) is not dicts[f"{field}s"].get(PROVIDER)
                if field
                in (
                    "breaker",
                    "semaphore",
                )
                else True
            )

    def test_the_same_connection_gets_the_same_objects(self) -> None:
        dicts, state = _dicts(), self._state()
        one = limiters_for(state, PROVIDER, _tenant(CONN_A), **dicts)
        two = limiters_for(state, PROVIDER, _tenant(CONN_A), **dicts)
        assert one.breaker is two.breaker
        assert one.semaphore is two.semaphore

    @pytest.mark.parametrize(
        "override",
        [None, _platform(), _platform(CONN_A), _tenant(None)],
        ids=["no-override", "platform", "platform-with-id", "tenant-no-id"],
    )
    def test_everything_else_keeps_the_provider_name(self, override: Any) -> None:
        dicts, state = _dicts(), self._state()
        got = limiters_for(state, PROVIDER, override, **dicts)

        assert got.tenant_scoped is False
        assert got.breaker is dicts["breakers"][PROVIDER]
        assert got.rate_limiter is dicts["rate_limiters"][PROVIDER]
        assert got.queue is dicts["queues"][PROVIDER]
        assert got.semaphore is dicts["semaphores"][PROVIDER]

    def test_a_provider_with_no_entry_stays_unlimited_for_the_platform(self) -> None:
        got = limiters_for(
            self._state(), PROVIDER, None, rate_limiters={}, queues={}, breakers={}, semaphores={}
        )
        assert (got.breaker, got.rate_limiter, got.queue, got.semaphore) == (None,) * 4

    def test_it_starts_from_the_floor(self) -> None:
        got = limiters_for(self._state(), PROVIDER, _tenant(CONN_A), **_dicts())
        assert got.semaphore.limit == PROVIDER_MAX_CONCURRENT_FLOOR
        assert got.breaker._failure_threshold == USER_LANE_FLOOR.failure_threshold
        assert got.rate_limiter.rpm_limit == 0
        assert got.queue is not None

    def test_max_concurrent_on_the_connection_wins_over_the_floor(self) -> None:
        got = limiters_for(self._state(), PROVIDER, _tenant(CONN_A, max_concurrent=2), **_dicts())
        assert got.semaphore.limit == 2

    def test_a_changed_max_concurrent_moves_the_live_semaphore(self) -> None:
        dicts, state = _dicts(), self._state()
        before = limiters_for(state, PROVIDER, _tenant(CONN_A, max_concurrent=2), **dicts).semaphore
        after = limiters_for(state, PROVIDER, _tenant(CONN_A, max_concurrent=5), **dicts).semaphore
        assert after is before
        assert after.limit == 5

    @pytest.mark.parametrize("value", [0, -1, "many", True])
    def test_a_nonsense_max_concurrent_is_no_opinion(self, value: Any) -> None:
        assert ProviderOverride(max_concurrent=value).max_concurrent is None


class TestTheStoreIsBounded:
    def _get(self, store: ConnectionLimiters, connection_id: str) -> Any:
        return store.get(connection_id, PROVIDER, None)

    def test_it_never_grows_past_its_bound(self) -> None:
        store = ConnectionLimiters(max_entries=3)
        for index in range(50):
            self._get(store, f"c{index}")
        assert len(store) == 3

    def test_the_least_recently_used_goes_first(self) -> None:
        store = ConnectionLimiters(max_entries=2)
        first = self._get(store, "a")
        self._get(store, "b")
        assert self._get(store, "a") is first  # touched, so "b" is now the oldest
        self._get(store, "c")
        assert self._get(store, "a") is first
        assert "b" not in store

    async def test_an_entry_holding_permits_outlives_an_idle_one(self) -> None:
        store = ConnectionLimiters(max_entries=2)
        busy = self._get(store, "busy")
        await busy.semaphore.acquire()
        self._get(store, "idle")
        self._get(store, "new")
        assert "busy" in store
        assert "idle" not in store

    async def test_when_all_are_busy_the_bound_still_holds(self) -> None:
        store = ConnectionLimiters(max_entries=2)
        for name in ("a", "b"):
            await self._get(store, name).semaphore.acquire()
        self._get(store, "c")
        assert len(store) == 2


class TestTheRefreshIsUntouched:
    """Tenant entries live outside the provider-keyed dicts, so a refresh cannot reach them."""

    def test_the_provider_dicts_gain_no_connection_key(self) -> None:
        dicts = _dicts()
        limiters_for(SimpleNamespace(), PROVIDER, _tenant(CONN_A), **dicts)
        assert list(dicts["breakers"]) == [PROVIDER]
        assert list(dicts["semaphores"]) == [PROVIDER]
        assert list(dicts["rate_limiters"]) == [PROVIDER]
        assert list(dicts["queues"]) == [PROVIDER]

    def test_a_platform_limit_still_moves_the_platform_semaphore_only(self) -> None:
        dicts, state = _dicts(), SimpleNamespace()
        tenant = limiters_for(state, PROVIDER, _tenant(CONN_A), **dicts)
        snapshot = SimpleNamespace(
            ok=True,
            provider_limits=lambda: {PROVIDER: {"max_concurrent": 77}},
            lm_studio_parallel=lambda: None,
            lm_studio_live_lane_slots=lambda: None,
            lane_budgets=lambda: {(PROVIDER, "user"): {"failure_threshold": 99}},
        )

        apply_provider_limits(snapshot, dicts["semaphores"], {}, dicts["rate_limiters"])
        state.circuit_breakers = dicts["breakers"]
        apply_lane_budgets(snapshot, state)

        assert dicts["semaphores"][PROVIDER].limit == 77
        assert dicts["breakers"][PROVIDER]._failure_threshold == 99
        assert tenant.semaphore.limit == PROVIDER_MAX_CONCURRENT_FLOOR
        assert tenant.breaker._failure_threshold == USER_LANE_FLOOR.failure_threshold


class _Provider:
    """Fails for the connections told to, and can hold a call open."""

    credential_posture = None

    def __init__(self) -> None:
        self.dead: set[str | None] = set()
        self.calls: list[str | None] = []
        self.gate: asyncio.Event | None = None
        self.entered = asyncio.Event()

    def _connection(self, request: GenerateRequest) -> str | None:
        return request.provider_overrides[request.provider].connection_id

    async def generate(self, request: GenerateRequest):
        connection = self._connection(request)
        self.calls.append(connection)
        self.entered.set()
        if self.gate is not None and connection == CONN_A:
            await self.gate.wait()
        if connection in self.dead:
            raise ConnectionError("endpoint is down")
        return "ok", "", {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}

    async def generate_stream(self, request: GenerateRequest):
        connection = self._connection(request)
        self.calls.append(connection)
        if connection in self.dead:
            raise ConnectionError("endpoint is down")
        yield SimpleNamespace()  # pragma: no cover


def _app(provider: _Provider, name: str = PROVIDER) -> Any:
    from text.main import create_app

    settings = Settings(port=5099, log_level="debug")
    app = create_app(settings_override=settings)
    registry = ProviderRegistry()
    registry.register(name, provider)
    app.state.provider_registry = registry
    state = TaskState(task_id="t-1", status=TaskStatus.PENDING, provider=name, model="m")
    manager = AsyncMock()
    manager.create_task = AsyncMock(return_value=state)
    manager.update_task = AsyncMock(return_value=state)
    app.state.task_manager = manager
    app.state.settings = settings
    app.state.circuit_breakers = {name: CircuitBreaker(failure_threshold=2, recovery_timeout=30.0)}
    app.state.rate_limiters = {}
    app.state.provider_queues = {}
    app.state.provider_semaphores = {name: ResizableSemaphore(1)}
    app.state.shutdown_manager = None
    app.state.provider_timeouts = {}
    return app


async def _post(
    app: Any,
    connection_id: str | None,
    *,
    funding: str = "tenant",
    name: str = PROVIDER,
    **extra: Any,
) -> Any:
    headers = extra.pop("headers", {})
    override: dict[str, Any] = {"api_key": "k", "funding": funding, **extra}
    if connection_id is not None:
        override["connection_id"] = connection_id
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        return await client.post(
            "/api/v1/generate",
            headers=headers,
            json={
                "provider": name,
                "model": "m",
                "prompt": "hi",
                "provider_overrides": {name: override},
                "retry_config": {"max_retries": 0, "retry_on": []},
            },
        )


def _open_threshold(app: Any, connection_id: str) -> None:
    breaker = app.state.connection_limiters.get(connection_id, PROVIDER, None).breaker
    breaker._failure_threshold = 2


class TestTwoConnectionsOfOneProvider:
    async def test_one_failing_until_its_breaker_opens_leaves_the_other_alone(self) -> None:
        provider = _Provider()
        provider.dead.add(CONN_A)
        app = _app(provider)
        await _post(app, CONN_B)  # materialise both before tightening the threshold
        await _post(app, CONN_A)
        _open_threshold(app, CONN_A)

        codes = [(await _post(app, CONN_A)).status_code for _ in range(3)]

        assert codes[-1] == 503  # circuit open, refused without a call
        assert provider.calls.count(CONN_A) < 4
        store = app.state.connection_limiters
        assert store.get(CONN_A, PROVIDER, None).breaker.state is CircuitState.OPEN
        assert store.get(CONN_B, PROVIDER, None).breaker.state is CircuitState.CLOSED

        resp = await _post(app, CONN_B)

        assert resp.status_code == 200, resp.text

    async def test_the_platform_breaker_never_hears_about_it(self) -> None:
        provider = _Provider()
        provider.dead.add(CONN_A)
        app = _app(provider)

        for _ in range(3):
            await _post(app, CONN_A)

        assert app.state.circuit_breakers[PROVIDER].failure_count == 0
        assert (await _post(app, None, funding="platform")).status_code == 200

    async def test_a_platform_failure_still_opens_the_named_breaker(self) -> None:
        provider = _Provider()
        provider.dead.add(None)
        app = _app(provider)

        for _ in range(2):
            await _post(app, None, funding="platform")

        assert app.state.circuit_breakers[PROVIDER].state is CircuitState.OPEN
        # A tenant connection is not behind the platform's open circuit either.
        assert (await _post(app, CONN_B)).status_code == 200

    async def test_a_full_connection_blocks_only_itself(self, monkeypatch) -> None:
        from text.api.endpoints import generate as generate_module

        monkeypatch.setattr(generate_module, "_SEMAPHORE_ACQUIRE_TIMEOUT", 0.05)
        provider = _Provider()
        provider.gate = asyncio.Event()
        app = _app(provider)

        held = asyncio.create_task(_post(app, CONN_A, max_concurrent=1))
        await asyncio.wait_for(provider.entered.wait(), timeout=2)
        try:
            assert (await _post(app, CONN_A, max_concurrent=1)).status_code == 503
            assert (await _post(app, CONN_B, max_concurrent=1)).status_code == 200
            assert app.state.provider_semaphores[PROVIDER].in_flight == 0
        finally:
            provider.gate.set()
            await held
        assert app.state.connection_limiters.get(CONN_A, PROVIDER, None).semaphore.in_flight == 0

    async def test_a_tenant_lm_studio_row_stays_off_the_platform_lanes(self) -> None:
        """The live lane and the KV ledger describe the platform's LM Studio, not a tenant's."""
        from text.services.runtime_limits import finalize_kv_ledger, live_lane_semaphore

        provider = _Provider()
        provider.gate = asyncio.Event()
        app = _app(provider, LM_STUDIO_PROVIDER)
        live = live_lane_semaphore(app.state)
        ledger = finalize_kv_ledger(app.state)
        ledger.limit = 1

        held = asyncio.create_task(
            _post(app, CONN_A, name=LM_STUDIO_PROVIDER, headers={"X-Hope-Lane": LIVE_LANE})
        )
        await asyncio.wait_for(provider.entered.wait(), timeout=2)
        try:
            assert live.in_flight == 0
            assert app.state.provider_semaphores[LM_STUDIO_PROVIDER].in_flight == 0
        finally:
            provider.gate.set()
            resp = await held
        assert resp.status_code == 200, resp.text

    async def test_no_connection_id_reaches_a_metric(self) -> None:
        provider = _Provider()
        provider.dead.add(CONN_A)
        app = _app(provider)

        await _post(app, CONN_A)
        await _post(app, CONN_B)

        assert CIRCUIT_BREAKER_STATE._labelnames == ("provider",)
        exposed = generate_latest(REGISTRY).decode()
        assert CONN_A not in exposed
        assert CONN_B not in exposed

    async def test_a_tenant_breaker_does_not_write_the_providers_state_gauge(self) -> None:
        """One tenant's dead endpoint must not read as `openai` being down, nor hide that it is."""
        provider = _Provider()
        provider.dead.add(CONN_A)
        app = _app(provider)
        CIRCUIT_BREAKER_STATE.labels(provider=PROVIDER).set(0)
        await _post(app, CONN_A)
        app.state.connection_limiters.get(CONN_A, PROVIDER, None).breaker._failure_threshold = 1

        await _post(app, CONN_A)

        assert app.state.connection_limiters.get(CONN_A, PROVIDER, None).breaker.state is (
            CircuitState.OPEN
        )
        assert CIRCUIT_BREAKER_STATE.labels(provider=PROVIDER)._value.get() == 0


class TestTheStreamingPath:
    async def _stream(self, provider: _Provider, connection_id: str, **kwargs: Any) -> None:
        manager = AsyncMock()
        request = GenerateRequest(
            prompt="p",
            provider=PROVIDER,
            model="m",
            stream=True,
            provider_overrides={PROVIDER: {"api_key": "k", "connection_id": connection_id}},
        )
        await _run_streaming_generation(
            manager,
            provider,
            f"task-{connection_id}",
            request,
            provider_name=PROVIDER,
            model="m",
            tenant_id="t",
            **kwargs,
        )

    async def test_a_failure_lands_on_the_connections_breaker_only(self) -> None:
        provider = _Provider()
        provider.dead.add(CONN_A)
        platform = CircuitBreaker(failure_threshold=1, recovery_timeout=30.0)
        mine = CircuitBreaker(failure_threshold=1, recovery_timeout=30.0)

        await self._stream(
            provider, CONN_A, circuit_breakers={PROVIDER: platform}, connection_breaker=mine
        )

        assert mine.state is CircuitState.OPEN
        assert platform.state is CircuitState.CLOSED

    async def test_the_route_hands_the_producer_the_connections_breaker(self, monkeypatch) -> None:
        from text.api.endpoints import generate as generate_module

        seen: dict[str, Any] = {}

        async def fake_producer(*_a: Any, **kwargs: Any) -> None:
            seen.update(kwargs)

        monkeypatch.setattr(generate_module, "run_generation_producer", fake_producer)
        app = _app(_Provider())
        app.state.redis = None
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            await client.post(
                "/api/v1/generate",
                json={
                    "provider": PROVIDER,
                    "model": "m",
                    "prompt": "hi",
                    "stream": True,
                    "provider_overrides": {
                        PROVIDER: {"api_key": "k", "funding": "tenant", "connection_id": CONN_A}
                    },
                },
            )
            await asyncio.sleep(0)

        expected = app.state.connection_limiters.get(CONN_A, PROVIDER, None).breaker
        assert seen["connection_breaker"] is expected

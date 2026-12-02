"""C-2 client: `model=<slug>` → `ResolvedServingSpec` through the gateway, per tenant.

`GET {gateway}/internal/models/{slug}/serving-spec?service=vllm` with `X-Service-Token` and
`X-Tenant-Id`. Cache key `(tenant_id, slug)` — the tenant is ALWAYS in the key, because the
same slug can name a tenant's BYO row for one caller and the SYSTEM row for another (review
focus 2). Positive TTL 60 s, negative TTL 10 s (a settled 404 / 409), single-flight per key;
a fault (5xx, transport, malformed body) raises and caches nothing.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from hope_vllm.core.serving_spec_client import (
    ModelNotFound,
    ModelNotServable,
    ServingSpecClient,
    ServingSpecUnavailable,
)
from hope_vllm.engine.pool import EnginePool, PoolConfig
from hope_vllm.spec import ResolvedServingSpec
from hope_vllm.tests.conftest import serving_spec_payload
from hope_vllm.tests.fakes import FakeEngineFactory

FIXTURE = Path(__file__).resolve().parents[6] / "tests/contracts/resolved-serving-spec.fixture.json"
GATEWAY = "http://gateway.test/api/v1"
TENANT_A = "a0000000-0000-0000-0000-00000000000a"
TENANT_B = "b0000000-0000-0000-0000-00000000000b"
SLUG = "arcaai-whisper-large-ml-en-vllm"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class Gateway:
    """A stand-in serving-spec route. `responses[(tenant, slug)]` = (status, body)."""

    def __init__(self) -> None:
        self.responses: dict[tuple[str, str], tuple[int, Any]] = {}
        self.default: tuple[int, Any] = (200, json.loads(FIXTURE.read_text()))
        self.requests: list[httpx.Request] = []
        self.delay_s = 0.0

    async def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.delay_s:
            await asyncio.sleep(self.delay_s)
        slug = request.url.path.split("/models/", 1)[1].split("/serving-spec", 1)[0]
        tenant = request.headers.get("X-Tenant-Id", "")
        status, body = self.responses.get((tenant, slug), self.default)
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)


def make_client(gateway: Gateway, clock: Clock | None = None) -> ServingSpecClient:
    return ServingSpecClient(
        base_url=GATEWAY,
        token="tok-123",
        transport=httpx.MockTransport(gateway.handler),
        time_func=clock or Clock(),
    )


async def test_resolves_the_committed_fixture_with_the_house_headers() -> None:
    gateway = Gateway()
    spec = await make_client(gateway).resolve(SLUG, TENANT_A)

    assert spec == ResolvedServingSpec.model_validate(json.loads(FIXTURE.read_text()))
    (request,) = gateway.requests
    assert request.method == "GET"
    assert request.url.path == f"/api/v1/internal/models/{SLUG}/serving-spec"
    # The gateway's InternalServiceTokenGuard picks its secret by `?service=`.
    assert request.url.params["service"] == "vllm"
    assert request.headers["X-Service-Token"] == "tok-123"
    assert request.headers["X-Tenant-Id"] == TENANT_A


async def test_a_slug_is_path_escaped() -> None:
    gateway = Gateway()
    gateway.default = (404, {"code": "MODEL_NOT_FOUND"})
    with pytest.raises(ModelNotFound):
        await make_client(gateway).resolve("a/b?c", TENANT_A)
    (request,) = gateway.requests
    assert request.url.raw_path.startswith(b"/api/v1/internal/models/a%2Fb%3Fc/serving-spec")


async def test_a_second_call_within_the_ttl_makes_no_second_request() -> None:
    gateway, clock = Gateway(), Clock()
    client = make_client(gateway, clock)
    first = await client.resolve(SLUG, TENANT_A)
    clock.now += 59
    second = await client.resolve(SLUG, TENANT_A)
    assert first == second
    assert len(gateway.requests) == 1

    clock.now += 2  # 61 s: expired
    await client.resolve(SLUG, TENANT_A)
    assert len(gateway.requests) == 2


async def test_two_tenants_asking_for_the_same_slug_make_two_requests() -> None:
    gateway = Gateway()
    client = make_client(gateway)
    await client.resolve(SLUG, TENANT_A)
    await client.resolve(SLUG, TENANT_B)
    assert [r.headers["X-Tenant-Id"] for r in gateway.requests] == [TENANT_A, TENANT_B]


async def test_a_404_is_model_not_found_and_negatively_cached_for_10_s() -> None:
    gateway, clock = Gateway(), Clock()
    gateway.default = (404, {"code": "MODEL_NOT_FOUND"})
    client = make_client(gateway, clock)

    with pytest.raises(ModelNotFound):
        await client.resolve(SLUG, TENANT_A)
    clock.now += 9
    with pytest.raises(ModelNotFound):
        await client.resolve(SLUG, TENANT_A)
    assert len(gateway.requests) == 1

    clock.now += 2  # 11 s: the negative entry expired
    gateway.default = (200, json.loads(FIXTURE.read_text()))
    assert (await client.resolve(SLUG, TENANT_A)).slug == SLUG
    assert len(gateway.requests) == 2


@pytest.mark.parametrize("reason", ["FORMAT_UNSUPPORTED", "SERVING_FACTS_MISSING", "DISABLED"])
async def test_a_409_is_model_not_servable_with_its_reason(reason: str) -> None:
    gateway, clock = Gateway(), Clock()
    gateway.default = (409, {"code": "MODEL_NOT_SERVABLE", "reason": reason})
    client = make_client(gateway, clock)
    with pytest.raises(ModelNotServable) as info:
        await client.resolve(SLUG, TENANT_A)
    assert info.value.reason == reason
    # A settled answer — negatively cached like a 404.
    with pytest.raises(ModelNotServable):
        await client.resolve(SLUG, TENANT_A)
    assert len(gateway.requests) == 1


async def test_a_409_without_a_reason_still_names_one() -> None:
    gateway = Gateway()
    gateway.default = (409, {"code": "MODEL_NOT_SERVABLE"})
    with pytest.raises(ModelNotServable) as info:
        await make_client(gateway).resolve(SLUG, TENANT_A)
    assert info.value.reason == "UNKNOWN"


@pytest.mark.parametrize(
    "response",
    [
        (500, {"message": "boom"}),
        (503, {"message": "down"}),
        (401, {"message": "bad token"}),
        (200, "not json"),
        (200, {"slug": SLUG}),  # 200 but not the contract shape
    ],
)
async def test_a_fault_raises_and_is_not_cached(response: tuple[int, Any]) -> None:
    gateway = Gateway()
    gateway.default = response
    client = make_client(gateway)
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_A)
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_A)
    assert len(gateway.requests) == 2  # nothing cached

    gateway.default = (200, json.loads(FIXTURE.read_text()))
    assert (await client.resolve(SLUG, TENANT_A)).slug == SLUG


async def test_a_transport_failure_raises_and_is_not_cached() -> None:
    calls = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ConnectError("refused", request=request)

    client = ServingSpecClient(
        base_url=GATEWAY, token="t", transport=httpx.MockTransport(handler), time_func=Clock()
    )
    for _ in range(2):
        with pytest.raises(ServingSpecUnavailable):
            await client.resolve(SLUG, TENANT_A)
    # TASK-1184 W8 F1 — a CONNECT failure is retried on a fresh connection before it raises;
    # nothing is cached, so the second resolve pays the same bounded attempts again.
    from hope_vllm.core.serving_spec_client import MAX_CONNECT_RETRIES

    assert calls == 2 * (1 + MAX_CONNECT_RETRIES)


async def test_no_gateway_configured_is_unavailable_without_a_request() -> None:
    client = ServingSpecClient(base_url="", token="t", time_func=Clock())
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_A)


async def test_concurrent_first_calls_make_one_request() -> None:
    gateway = Gateway()
    gateway.delay_s = 0.05
    client = make_client(gateway)
    specs = await asyncio.gather(*(client.resolve(SLUG, TENANT_A) for _ in range(10)))
    assert len({s.runtime_key for s in specs}) == 1
    assert len(gateway.requests) == 1


async def test_concurrent_first_calls_share_one_failure_too() -> None:
    gateway = Gateway()
    gateway.delay_s = 0.05
    gateway.default = (500, {"message": "boom"})
    client = make_client(gateway)
    results = await asyncio.gather(
        *(client.resolve(SLUG, TENANT_A) for _ in range(5)), return_exceptions=True
    )
    assert all(isinstance(r, ServingSpecUnavailable) for r in results)
    assert len(gateway.requests) == 1


async def test_same_slug_for_two_tenants_yields_two_runtime_keys_and_two_engines() -> None:
    """Review focus 2: tenant A's BYO row must never be served to tenant B under the slug."""
    gateway = Gateway()
    gateway.responses[(TENANT_A, SLUG)] = (
        200,
        serving_spec_payload(tenantId=TENANT_A, runtimeKey="byo-a-row:v1", vramGiB=2),
    )
    gateway.responses[(TENANT_B, SLUG)] = (
        200,
        serving_spec_payload(runtimeKey="system-row:v1", vramGiB=2),
    )
    client = make_client(gateway)
    spec_a = await client.resolve(SLUG, TENANT_A)
    spec_b = await client.resolve(SLUG, TENANT_B)
    assert spec_a.runtime_key != spec_b.runtime_key

    factory = FakeEngineFactory()
    pool_config = PoolConfig(
        accepted_kinds=frozenset({"asr"}), pins=(), vram_budget_gib=6.0, max_resident=2
    )
    pool = EnginePool(factory, pool_config=lambda: pool_config)
    async with pool.lease(spec_a) as engine_a, pool.lease(spec_b) as engine_b:
        assert engine_a is not engine_b
    assert factory.builds == ["byo-a-row:v1", "system-row:v1"]
    assert engine_a.spec.tenant_id == TENANT_A  # type: ignore[attr-defined]
    await pool.close()


# ── fix round 1 · M3: the cache is bounded ──────────────────────────────────


async def test_expired_entries_are_pruned_on_insert() -> None:
    gateway, clock = Gateway(), Clock()
    client = make_client(gateway, clock)
    for i in range(5):
        await client.resolve(SLUG, f"tenant-{i}")
    clock.now += 61  # all five expired
    await client.resolve(SLUG, "tenant-new")
    assert client.cache_size() == 1


async def test_the_cache_holds_at_most_max_entries_evicting_the_oldest() -> None:
    gateway, clock = Gateway(), Clock()
    client = ServingSpecClient(
        base_url=GATEWAY,
        token="t",
        transport=httpx.MockTransport(gateway.handler),
        time_func=clock,
        max_entries=3,
    )
    for i in range(5):
        await client.resolve(SLUG, f"tenant-{i}")
    assert client.cache_size() == 3
    before = len(gateway.requests)
    await client.resolve(SLUG, "tenant-4")  # newest: still cached
    assert len(gateway.requests) == before
    await client.resolve(SLUG, "tenant-0")  # oldest: evicted, fetched again
    assert len(gateway.requests) == before + 1


def test_the_default_bound_is_1024() -> None:
    from hope_vllm.core.serving_spec_client import MAX_CACHE_ENTRIES

    assert MAX_CACHE_ENTRIES == 1024


# ── TASK-1184 W8 F1 (E-19 F-19.1): a stale gateway endpoint must not fail ASR ──────────────
#
# After a node loss the gateway Service still lists the dead API pod for tens of seconds, so a
# connection can land on it and time out (`serving-spec lookup failed: ConnectTimeout`). Every
# such lookup failed the transcription with 503 `serving_spec_unavailable`, and STT dropped the
# final. Two defences: a connect failure is retried on a fresh connection (the request never
# reached the gateway), and a fault is served the LAST GOOD spec of the same (tenant, slug) for a
# bounded grace — never another tenant's.


def _connect_failing_handler(gateway: Gateway, failures: int, exc: type[Exception]) -> Any:
    seen = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal seen
        seen += 1
        if seen <= failures:
            gateway.requests.append(request)
            raise exc("dead endpoint", request=request)
        return await gateway.handler(request)

    return handler


@pytest.mark.parametrize("exc", [httpx.ConnectTimeout, httpx.ConnectError])
async def test_a_connect_failure_is_retried_on_a_fresh_connection(exc: type[Exception]) -> None:
    gateway = Gateway()
    client = ServingSpecClient(
        base_url=GATEWAY,
        token="t",
        transport=httpx.MockTransport(_connect_failing_handler(gateway, 1, exc)),
        time_func=Clock(),
    )
    spec = await client.resolve(SLUG, TENANT_A)
    assert spec.slug == SLUG
    assert len(gateway.requests) == 2


async def test_connect_retries_are_bounded() -> None:
    from hope_vllm.core.serving_spec_client import MAX_CONNECT_RETRIES

    gateway = Gateway()
    client = ServingSpecClient(
        base_url=GATEWAY,
        token="t",
        transport=httpx.MockTransport(
            _connect_failing_handler(gateway, 10_000, httpx.ConnectTimeout)
        ),
        time_func=Clock(),
    )
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_A)
    assert len(gateway.requests) == 1 + MAX_CONNECT_RETRIES


async def test_a_read_timeout_is_not_connect_retried() -> None:
    calls = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ReadTimeout("slow", request=request)

    client = ServingSpecClient(
        base_url=GATEWAY, token="t", transport=httpx.MockTransport(handler), time_func=Clock()
    )
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_A)
    assert calls == 1


async def test_the_connect_timeout_is_short_and_the_read_timeout_unchanged() -> None:
    from hope_vllm.core.serving_spec_client import CONNECT_TIMEOUT_S, DEFAULT_TIMEOUT_S

    gateway = Gateway()
    await make_client(gateway).resolve(SLUG, TENANT_A)
    (request,) = gateway.requests
    timeouts = request.extensions["timeout"]
    assert timeouts["connect"] == CONNECT_TIMEOUT_S < DEFAULT_TIMEOUT_S
    assert timeouts["read"] == DEFAULT_TIMEOUT_S


@pytest.mark.parametrize("fault", ["status", "transport"])
async def test_a_fault_after_expiry_serves_the_last_good_spec(fault: str) -> None:
    gateway, clock = Gateway(), Clock()
    client = make_client(gateway, clock)
    good = await client.resolve(SLUG, TENANT_A)

    clock.now += 61  # the positive entry expired
    if fault == "status":
        gateway.default = (503, {"message": "down"})
    else:

        async def dead(request: httpx.Request) -> httpx.Response:
            gateway.requests.append(request)
            raise httpx.ConnectTimeout("dead endpoint", request=request)

        client._transport = httpx.MockTransport(dead)
    assert await client.resolve(SLUG, TENANT_A) == good
    # Served stale, it is held briefly: the next call does not pay the fault again.
    before = len(gateway.requests)
    assert await client.resolve(SLUG, TENANT_A) == good
    assert len(gateway.requests) == before


async def test_the_stale_grace_is_bounded() -> None:
    from hope_vllm.core.serving_spec_client import POSITIVE_TTL_S, STALE_GRACE_S

    gateway, clock = Gateway(), Clock()
    client = make_client(gateway, clock)
    await client.resolve(SLUG, TENANT_A)
    clock.now += POSITIVE_TTL_S + STALE_GRACE_S + 1
    gateway.default = (503, {"message": "down"})
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_A)


async def test_a_stale_spec_is_never_served_to_another_tenant() -> None:
    gateway, clock = Gateway(), Clock()
    client = make_client(gateway, clock)
    await client.resolve(SLUG, TENANT_A)
    clock.now += 61
    gateway.default = (503, {"message": "down"})
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_B)


async def test_a_settled_refusal_replaces_the_last_good_spec() -> None:
    """A row disabled since: the gateway's settled 409 wins, the old spec is not served again."""
    gateway, clock = Gateway(), Clock()
    client = make_client(gateway, clock)
    await client.resolve(SLUG, TENANT_A)
    clock.now += 61
    gateway.default = (409, {"reason": "DISABLED"})
    with pytest.raises(ModelNotServable):
        await client.resolve(SLUG, TENANT_A)
    clock.now += 11  # the negative entry expired
    gateway.default = (503, {"message": "down"})
    with pytest.raises(ServingSpecUnavailable):
        await client.resolve(SLUG, TENANT_A)

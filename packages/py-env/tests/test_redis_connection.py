"""TASK-1184 W1 (OD-7) — the Python half of the one Redis connection spec.

Same variables, same modes as the TypeScript ``parseRedisConnectionSpec``:
``REDIS_MODE`` (unset = standalone from the service's own Redis URL, so no
manifest changes), ``REDIS_ENDPOINTS``, ``REDIS_SENTINEL_NAME``, ``REDIS_TLS``,
``REDIS_NAT_MAP``; passwords from the secret path (host env > Vault Agent file >
env file). And the ``redis-py#3874`` workaround, reproduced against the stock
redis-py classes first.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import redis
import redis.asyncio as aioredis
from redis.asyncio.cluster import RedisCluster as AsyncRedisCluster
from redis.asyncio.sentinel import SentinelConnectionPool as AsyncSentinelConnectionPool
from redis.asyncio.sentinel import SentinelManagedConnection as AsyncSentinelManagedConnection
from redis.sentinel import SentinelConnectionPool as SyncSentinelConnectionPool
from redis.sentinel import SentinelManagedConnection as SyncSentinelManagedConnection

from hope_env.redis_connection import (
    MAX_BLOCK_MS,
    RedisConnectionSpec,
    RedisEndpoint,
    RedisSpecError,
    ReResolvingSentinelConnection,
    ReResolvingSentinelSSLConnection,
    ReResolvingSyncSentinelConnection,
    create_redis,
    create_sync_redis,
    describe_redis_target,
    finite_block_ms,
    is_nogroup_error,
    redis_spec_from_env,
)

SENTINEL_ENV = {
    "REDIS_MODE": "sentinel",
    "REDIS_ENDPOINTS": "s0:26379, s1",
    "REDIS_SENTINEL_NAME": "hope",
}


# ── the spec ──────────────────────────────────────────────────────────────────


def test_unset_mode_is_standalone_from_the_service_url_unchanged() -> None:
    spec = redis_spec_from_env("redis://:pw@hope-redis:6380/2", environ={})
    assert spec.mode == "standalone"
    assert spec.url == "redis://:pw@hope-redis:6380/2"
    assert spec.endpoints == (RedisEndpoint("hope-redis", 6380),)
    assert spec.password == "pw"
    assert spec.db == 2
    assert spec.tls is False


def test_standalone_falls_back_to_redis_url_then_host_port() -> None:
    assert (
        redis_spec_from_env(None, environ={"REDIS_URL": "redis://u:6379"}).url == "redis://u:6379"
    )
    spec = redis_spec_from_env(None, environ={"REDIS_HOST": "h", "REDIS_PORT": "6390"})
    assert spec.url == "redis://h:6390"
    assert redis_spec_from_env(None, environ={}).url == "redis://localhost:6379"


def test_rediss_scheme_means_tls() -> None:
    assert redis_spec_from_env("rediss://h:6379", environ={}).tls is True


def test_sentinel_reads_endpoints_name_and_both_passwords_from_the_secret_path() -> None:
    env = {**SENTINEL_ENV, "REDIS_TLS": "true", "REDIS_PASS": "data", "REDIS_SENTINEL_PASS": "sent"}
    spec = redis_spec_from_env("redis://ignored-host:6379/1", environ=env)
    assert spec.mode == "sentinel"
    assert spec.endpoints == (RedisEndpoint("s0", 26379), RedisEndpoint("s1", 26379))
    assert spec.sentinel_name == "hope"
    assert spec.password == "data"
    assert spec.sentinel_password == "sent"
    assert spec.tls is True
    assert spec.db == 1  # the db index still comes from the service URL


def test_sentinel_data_password_falls_back_to_the_service_url() -> None:
    spec = redis_spec_from_env("redis://:from-url@x:6379", environ=dict(SENTINEL_ENV))
    assert spec.password == "from-url"


def test_vault_agent_file_outranks_the_env_file_but_not_the_host(tmp_path: Path) -> None:
    (tmp_path / "REDIS_SENTINEL_PASS").write_text("from-vault\n")
    env = {**SENTINEL_ENV, "HOPE_SECRETS_DIR": str(tmp_path)}
    assert redis_spec_from_env(None, environ=env).sentinel_password == "from-vault"
    host = {**env, "REDIS_SENTINEL_PASS": "from-host"}
    assert redis_spec_from_env(None, environ=host).sentinel_password == "from-host"


def test_unfilled_placeholder_is_no_password() -> None:
    env = {**SENTINEL_ENV, "REDIS_SENTINEL_PASS": "CHANGE_ME"}
    assert redis_spec_from_env(None, environ=env).sentinel_password is None


@pytest.mark.parametrize(
    ("env", "needle"),
    [
        ({"REDIS_MODE": "replicated"}, "REDIS_MODE"),
        ({"REDIS_MODE": "sentinel", "REDIS_SENTINEL_NAME": "hope"}, "REDIS_ENDPOINTS"),
        ({"REDIS_MODE": "sentinel", "REDIS_ENDPOINTS": "a:26379"}, "REDIS_SENTINEL_NAME"),
        ({"REDIS_MODE": "cluster"}, "REDIS_ENDPOINTS"),
        ({"REDIS_MODE": "cluster", "REDIS_ENDPOINTS": "a:0"}, "port"),
        (
            {"REDIS_MODE": "cluster", "REDIS_ENDPOINTS": "a", "REDIS_NAT_MAP": "junk"},
            "REDIS_NAT_MAP",
        ),
    ],
)
def test_a_broken_topology_is_refused_by_name(env: dict[str, str], needle: str) -> None:
    with pytest.raises(RedisSpecError, match=needle):
        redis_spec_from_env(None, environ=env)


def test_cluster_seeds_and_nat_map() -> None:
    env = {
        "REDIS_MODE": "cluster",
        "REDIS_ENDPOINTS": "c0:6379,c1",
        "REDIS_NAT_MAP": "10.42.0.5:6379=192.168.10.21:30001",
    }
    spec = redis_spec_from_env(None, environ=env)
    assert spec.endpoints == (RedisEndpoint("c0", 6379), RedisEndpoint("c1", 6379))
    assert spec.nat_map == {("10.42.0.5", 6379): ("192.168.10.21", 30001)}


def test_describe_never_carries_a_secret() -> None:
    env = {**SENTINEL_ENV, "REDIS_PASS": "pw-data-x1", "REDIS_SENTINEL_PASS": "pw-sent-x2"}
    spec = redis_spec_from_env(None, environ=env)
    described = describe_redis_target(spec)
    assert described == {
        "mode": "sentinel",
        "endpoints": "s0:26379,s1:26379",
        "sentinel_name": "hope",
        "tls": False,
    }
    assert "pw-" not in repr(described)
    assert "pw-" not in repr(spec)  # the dataclass repr hides both passwords too


# ── the factories ─────────────────────────────────────────────────────────────


async def test_standalone_command_client_is_from_url_with_the_callers_kwargs() -> None:
    spec = redis_spec_from_env("redis://:pw@h:6390/3", environ={})
    client = create_redis(spec, "command", decode_responses=True, socket_timeout=2)
    try:
        assert isinstance(client, aioredis.Redis)
        kwargs = client.connection_pool.connection_kwargs
        assert (kwargs["host"], kwargs["port"], kwargs["db"], kwargs["password"]) == (
            "h",
            6390,
            3,
            "pw",
        )
        assert kwargs["decode_responses"] is True
        assert kwargs["socket_timeout"] == 2
    finally:
        await client.aclose()


async def test_blocking_reader_has_no_socket_timeout_shorter_than_block() -> None:
    client = create_redis(redis_spec_from_env("redis://h:6390", environ={}), "blocking-reader")
    try:
        kwargs = client.connection_pool.connection_kwargs
        assert kwargs.get("socket_timeout") is None
        assert kwargs["health_check_interval"] == 30
    finally:
        await client.aclose()


@pytest.mark.parametrize("role", ["blocking-reader", "pubsub"])
async def test_a_blocking_roles_connections_really_have_no_socket_timeout(role: str) -> None:
    """TASK-1184 W8 A9 (lab caveat #79): redis-py 8 defaults an asyncio connection's
    ``socket_timeout`` to 5 s when the pool passes none. STT's XREADGROUP/XREAD BLOCK is 5 s, so
    every quiet read timed out client-side, redis-py dropped the connection and the next read
    reconnected (HELLO + 2 CLIENT SETINFO + MAINT_NOTIFICATIONS): ~1 new connection per live
    session every ~4 s in the lab. The role must set ``None`` explicitly, on the CONNECTION."""
    client = create_redis(redis_spec_from_env("redis://h:6390", environ={}), role)  # type: ignore[arg-type]
    try:
        assert client.connection_pool.make_connection().socket_timeout is None
    finally:
        await client.aclose()


async def test_a_url_socket_timeout_still_wins_over_the_role_default() -> None:
    spec = redis_spec_from_env("redis://h:6390/0?socket_timeout=7", environ={})
    client = create_redis(spec, "blocking-reader")
    try:
        assert client.connection_pool.make_connection().socket_timeout == 7
    finally:
        await client.aclose()


async def test_the_command_role_keeps_the_client_library_default() -> None:
    client = create_redis(redis_spec_from_env("redis://h:6390", environ={}), "command")
    try:
        assert client.connection_pool.make_connection().socket_timeout is not None
    finally:
        await client.aclose()


async def test_sentinel_client_uses_master_for_with_the_3874_workaround() -> None:
    env = {**SENTINEL_ENV, "REDIS_PASS": "data", "REDIS_SENTINEL_PASS": "sent"}
    client = create_redis(redis_spec_from_env(None, environ=env), "command")
    try:
        pool = client.connection_pool
        assert isinstance(pool, AsyncSentinelConnectionPool)
        assert pool.service_name == "hope"
        assert pool.connection_class is ReResolvingSentinelConnection
        assert pool.connection_kwargs["password"] == "data"
        sentinels = pool.sentinel_manager.sentinels
        assert [s.connection_pool.connection_kwargs["host"] for s in sentinels] == ["s0", "s1"]
        assert sentinels[0].connection_pool.connection_kwargs["password"] == "sent"
    finally:
        await client.aclose()


def test_sentinel_username_is_read_from_env_and_unset_means_password_only() -> None:
    # Lab E-11 (2026-11-26): valkey-helm Sentinels run `user default off`, so a password with
    # no username (AUTH as `default`) got WRONGPASS / MasterNotFoundError on every client.
    env = {**SENTINEL_ENV, "REDIS_SENTINEL_USERNAME": " sentinel ", "REDIS_SENTINEL_PASS": "sent"}
    assert redis_spec_from_env(None, environ=env).sentinel_username == "sentinel"
    assert (
        redis_spec_from_env(
            None, environ={**SENTINEL_ENV, "REDIS_SENTINEL_USERNAME": ""}
        ).sentinel_username
        is None
    )
    assert (
        redis_spec_from_env(
            "redis://h:1", environ={"REDIS_SENTINEL_USERNAME": "sentinel"}
        ).sentinel_username
        is None
    )


async def test_sentinel_username_reaches_the_sentinel_connections_not_the_data_nodes() -> None:
    env = {
        **SENTINEL_ENV,
        "REDIS_PASS": "data",
        "REDIS_SENTINEL_USERNAME": "sentinel",
        "REDIS_SENTINEL_PASS": "sent",
    }
    client = create_redis(redis_spec_from_env(None, environ=env), "command")
    try:
        sentinel_kwargs = client.connection_pool.sentinel_manager.sentinels[
            0
        ].connection_pool.connection_kwargs
        assert sentinel_kwargs["username"] == "sentinel"
        assert sentinel_kwargs["password"] == "sent"
        assert client.connection_pool.connection_kwargs.get("username") is None
    finally:
        await client.aclose()


def test_sync_sentinel_client_sends_the_sentinel_username() -> None:
    env = {**SENTINEL_ENV, "REDIS_SENTINEL_USERNAME": "sentinel", "REDIS_SENTINEL_PASS": "sent"}
    client = create_sync_redis(redis_spec_from_env(None, environ=env), "broker")
    sentinel_kwargs = client.connection_pool.sentinel_manager.sentinels[
        0
    ].connection_pool.connection_kwargs
    assert sentinel_kwargs["username"] == "sentinel"


async def test_sentinel_tls_picks_the_ssl_variant_for_both_hops() -> None:
    env = {**SENTINEL_ENV, "REDIS_TLS": "1"}
    client = create_redis(redis_spec_from_env(None, environ=env), "pubsub")
    try:
        assert client.connection_pool.connection_class is ReResolvingSentinelSSLConnection
        sentinel = client.connection_pool.sentinel_manager.sentinels[0]
        assert sentinel.connection_pool.connection_class.__name__ == "SSLConnection"
    finally:
        await client.aclose()


def test_cluster_client_is_a_redis_cluster_with_address_remap() -> None:
    env = {
        "REDIS_MODE": "cluster",
        "REDIS_ENDPOINTS": "c0:6379",
        "REDIS_NAT_MAP": "10.0.0.1:6379=lab:30001",
    }
    client = create_redis(redis_spec_from_env(None, environ=env), "command")
    assert isinstance(client, AsyncRedisCluster)
    remap = client.nodes_manager.address_remap
    assert remap is not None
    assert remap(("10.0.0.1", 6379)) == ("lab", 30001)
    assert remap(("10.0.0.9", 6379)) == ("10.0.0.9", 6379)


def test_unknown_role_is_refused() -> None:
    with pytest.raises(RedisSpecError, match="role"):
        create_redis(redis_spec_from_env("redis://h:1", environ={}), "audio-writer")  # type: ignore[arg-type]


def test_sync_broker_client_standalone_and_sentinel() -> None:
    standalone = create_sync_redis(redis_spec_from_env("redis://h:6390/4", environ={}), "broker")
    assert isinstance(standalone, redis.Redis)
    assert standalone.connection_pool.connection_kwargs["db"] == 4

    sentinel = create_sync_redis(redis_spec_from_env(None, environ=dict(SENTINEL_ENV)), "broker")
    assert isinstance(sentinel.connection_pool, SyncSentinelConnectionPool)
    assert sentinel.connection_pool.connection_class is ReResolvingSyncSentinelConnection


def test_sync_broker_refuses_cluster() -> None:
    """Dramatiq Lua touches unrelated keys: CROSSSLOT on a Cluster (Dramatiq leaves in W5)."""
    spec = redis_spec_from_env(None, environ={"REDIS_MODE": "cluster", "REDIS_ENDPOINTS": "c0"})
    with pytest.raises(RedisSpecError, match="cluster"):
        create_sync_redis(spec, "broker")


# ── blocking-reader helpers ───────────────────────────────────────────────────


def test_finite_block_ms() -> None:
    assert finite_block_ms(0) == MAX_BLOCK_MS
    assert finite_block_ms(None) == MAX_BLOCK_MS
    assert finite_block_ms(500) == 500
    assert finite_block_ms(10 * MAX_BLOCK_MS) == MAX_BLOCK_MS


def test_is_nogroup_error() -> None:
    assert is_nogroup_error(redis.ResponseError("NOGROUP No such key 'k' or consumer group 'g'"))
    assert not is_nogroup_error(redis.ResponseError("BUSYGROUP Consumer Group name already exists"))


# ── redis-py#3874 ─────────────────────────────────────────────────────────────
#
# After a failover the connection's socket is gone. The next command reconnects
# through ``send_packed_command`` → ``connect_check_health`` — which retries the
# CACHED host/port and never asks Sentinel again (only ``connect()`` does). The
# fakes below record which address each (re)connect dialled.


class _FakeSentinelManager:
    def __init__(self, masters: list[tuple[str, int]]) -> None:
        self._masters = masters
        self.calls = 0

    async def discover_master(self, _name: str) -> tuple[str, int]:
        address = self._masters[min(self.calls, len(self._masters) - 1)]
        self.calls += 1
        return address

    def discover_master_sync(self, _name: str) -> tuple[str, int]:
        address = self._masters[min(self.calls, len(self._masters) - 1)]
        self.calls += 1
        return address


class _FakeWriter:
    def writelines(self, _data: Any) -> None:
        return None

    async def drain(self) -> None:
        return None


async def _dialled_after_failover(
    connection_class: type[AsyncSentinelManagedConnection],
) -> list[tuple[str, int]]:
    manager = _FakeSentinelManager([("old-primary", 6379), ("new-primary", 6379)])
    pool = AsyncSentinelConnectionPool("hope", manager, connection_class=connection_class)
    conn = pool.make_connection()
    dialled: list[tuple[str, int]] = []

    async def fake_connect() -> None:
        dialled.append((conn.host, conn.port))
        conn._reader = object()  # type: ignore[assignment]
        conn._writer = _FakeWriter()  # type: ignore[assignment]

    async def no_handshake(check_health: bool = True) -> None:
        return None

    conn._connect = fake_connect  # type: ignore[method-assign]
    conn.on_connect_check_health = no_handshake  # type: ignore[method-assign]

    await conn.connect()  # first connect: Sentinel says old-primary
    conn._reader = None  # the failover drops the socket
    conn._writer = None
    await conn.send_packed_command(b"PING", check_health=False)  # the next command reconnects
    return dialled


async def test_stock_async_sentinel_connection_reconnects_to_the_stale_master() -> None:
    """Characterises redis-py#3874 on the pinned version. If this starts failing, upstream fixed it:
    re-check the issue and drop the workaround."""
    assert await _dialled_after_failover(AsyncSentinelManagedConnection) == [
        ("old-primary", 6379),
        ("old-primary", 6379),
    ]


async def test_workaround_async_connection_re_resolves_the_master_on_reconnect() -> None:
    assert await _dialled_after_failover(ReResolvingSentinelConnection) == [
        ("old-primary", 6379),
        ("new-primary", 6379),
    ]


class _FakeSock:
    def sendall(self, _data: bytes) -> None:
        return None

    def close(self) -> None:
        return None


class _SyncManager(_FakeSentinelManager):
    def discover_master(self, name: str) -> tuple[str, int]:  # type: ignore[override]
        return self.discover_master_sync(name)


def _sync_dialled_after_failover(
    connection_class: type[SyncSentinelManagedConnection],
) -> list[tuple[str, int]]:
    manager = _SyncManager([("old-primary", 6379), ("new-primary", 6379)])
    pool = SyncSentinelConnectionPool("hope", manager, connection_class=connection_class)
    conn = pool.make_connection()
    dialled: list[tuple[str, int]] = []

    def fake_connect() -> _FakeSock:
        dialled.append((conn.host, conn.port))
        return _FakeSock()

    conn._connect = fake_connect  # type: ignore[method-assign]
    conn.on_connect_check_health = lambda check_health=True: None  # type: ignore[method-assign]

    conn.connect()
    conn._sock = None
    conn.send_packed_command(b"PING", check_health=False)
    return dialled


def test_stock_sync_sentinel_connection_reconnects_to_the_stale_master() -> None:
    """The sync client (Dramatiq broker) has the same defect on the pinned version."""
    assert _sync_dialled_after_failover(SyncSentinelManagedConnection) == [
        ("old-primary", 6379),
        ("old-primary", 6379),
    ]


def test_workaround_sync_connection_re_resolves_the_master_on_reconnect() -> None:
    assert _sync_dialled_after_failover(ReResolvingSyncSentinelConnection) == [
        ("old-primary", 6379),
        ("new-primary", 6379),
    ]


def test_spec_is_frozen() -> None:
    spec = RedisConnectionSpec(
        mode="standalone", endpoints=(RedisEndpoint("h", 1),), url="redis://h:1"
    )
    with pytest.raises(AttributeError):
        spec.mode = "cluster"  # type: ignore[misc]


def test_sentinel_nat_map_translates_the_announced_master_address() -> None:
    env = {**SENTINEL_ENV, "REDIS_NAT_MAP": "10.42.0.5:6379=192.168.10.21:30001"}
    client = create_sync_redis(redis_spec_from_env(None, environ=env), "broker")
    manager = client.connection_pool.sentinel_manager
    state = {
        "ip": "10.42.0.5",
        "port": 6379,
        "is_master": True,
        "is_sdown": False,
        "is_odown": False,
        "num-other-sentinels": 2,
    }
    assert manager.check_master_state(state, "hope") is True
    assert (state["ip"], state["port"]) == ("192.168.10.21", 30001)


def test_hope_env_root_does_not_import_redis() -> None:
    """The vLLM image ships without redis; ``import hope_env`` must keep working there."""
    import subprocess
    import sys

    code = "import sys, hope_env; print('redis' in sys.modules)"
    import os

    # Pin THIS tree's source: the conda env's editable install points at the primary checkout.
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1] / "src")}
    out = subprocess.run(  # noqa: S603 — fixed argv, our own interpreter
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, env=env
    )
    assert out.stdout.strip() == "False"

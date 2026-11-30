"""TASK-1184 W1 (OD-7) — the ONE Redis connection spec and its role factories, Python side.

The TypeScript gateway parses the SAME variables in
``packages/applications/src/services/baseServices/redis/connection/redis-connection-spec.ts``;
both runtimes must agree, so a topology change is one set of env values for the
whole platform.

==================== ===============================================================
Variable             Meaning
==================== ===============================================================
``REDIS_MODE``       ``standalone`` (default when unset) · ``sentinel`` · ``cluster``
service URL          standalone: the service's own ``*_REDIS_URL`` / ``REDIS_URL`` —
                     unchanged, so an unset mode needs no manifest change
``REDIS_ENDPOINTS``  ``host:port,...`` — the Sentinels (sentinel) or seed nodes (cluster)
``REDIS_SENTINEL_NAME`` the Sentinel master set name (sentinel only, required)
``REDIS_SENTINEL_USERNAME`` Sentinel ACL user (sentinel only; unset = password-only AUTH)
``REDIS_TLS``        ``true``/``1`` → TLS to data nodes and Sentinels (``rediss://`` also)
``REDIS_NAT_MAP``    ``from:port=to:port,...`` announced → reachable address
``REDIS_PASS``       data-node password (secret path; falls back to the URL's password)
``REDIS_SENTINEL_PASS`` Sentinel password (secret path)
==================== ===============================================================

Secrets come from the secret path in the HOPE order — host env > Vault Agent file
(``HOPE_SECRETS_DIR``) > env file — and the ``CHANGE_ME`` placeholder means absent.

redis-py has no Sentinel URL scheme, which is why the spec is structured. Sentinel
clients are built with ``Sentinel.master_for`` and the connection classes below,
which work around ``redis/redis-py#3874``: after a failover, a connection whose
socket dropped reconnects on the next command through ``send_packed_command`` →
``connect_check_health``, which retries the CACHED host/port and never asks
Sentinel again. The subclasses route that path through ``connect()``, which does.
``tests/test_redis_connection.py`` reproduces the defect on the stock classes; when
upstream fixes it, that characterisation fails and the workaround can go.

Roles (async): ``command``, ``blocking-reader``, ``pubsub``. Sync: ``broker`` (the
Dramatiq ``RedisBroker`` client — refused in cluster mode, because Dramatiq's Lua
touches unrelated keys; Dramatiq itself leaves in W5). The audio writer and BullMQ
roles are gateway-only (TypeScript).
"""

from __future__ import annotations

import os
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, cast
from urllib.parse import unquote, urlsplit

import redis as _redis
import redis.asyncio as _aioredis
from redis import Redis as SyncRedis
from redis.asyncio import Redis as AsyncRedis
from redis.asyncio.cluster import ClusterNode as AsyncClusterNode
from redis.asyncio.cluster import RedisCluster as AsyncRedisCluster
from redis.asyncio.connection import SSLConnection as AsyncSSLConnection
from redis.asyncio.sentinel import Sentinel as AsyncSentinel
from redis.asyncio.sentinel import SentinelManagedConnection as AsyncSentinelManagedConnection
from redis.connection import SSLConnection as SyncSSLConnection
from redis.sentinel import Sentinel as SyncSentinel
from redis.sentinel import SentinelManagedConnection as SyncSentinelManagedConnection

from hope_env._provenance import is_file_injected
from hope_env.placeholders import is_placeholder
from hope_env.settings_sources import DEFAULT_SECRETS_DIR, SECRETS_DIR_ENV_VAR

__all__ = [
    "MAX_BLOCK_MS",
    "REDIS_SPEC_ENV_VARS",
    "AsyncRole",
    "ReResolvingSentinelConnection",
    "ReResolvingSentinelSSLConnection",
    "ReResolvingSyncSentinelConnection",
    "ReResolvingSyncSentinelSSLConnection",
    "RedisConnectionSpec",
    "RedisEndpoint",
    "RedisMode",
    "RedisSpecError",
    "SyncRole",
    "create_redis",
    "create_sync_redis",
    "describe_redis_target",
    "finite_block_ms",
    "is_nogroup_error",
    "redis_spec_from_env",
]

RedisMode = Literal["standalone", "sentinel", "cluster"]
AsyncRole = Literal["command", "blocking-reader", "pubsub"]
SyncRole = Literal["broker", "command"]

_MODES: tuple[str, ...] = ("standalone", "sentinel", "cluster")
_ASYNC_ROLES: tuple[str, ...] = ("command", "blocking-reader", "pubsub")
_SYNC_ROLES: tuple[str, ...] = ("broker", "command")
_TRUTHY = frozenset({"true", "1"})
_DEFAULT_REDIS_PORT = 6379
_DEFAULT_SENTINEL_PORT = 26379

#: Every env variable the spec reads (secrets included) — mirrored in ``turbo.json#globalEnv``.
REDIS_SPEC_ENV_VARS: tuple[str, ...] = (
    "REDIS_MODE",
    "REDIS_URL",
    "REDIS_HOST",
    "REDIS_PORT",
    "REDIS_ENDPOINTS",
    "REDIS_SENTINEL_NAME",
    "REDIS_SENTINEL_USERNAME",
    "REDIS_TLS",
    "REDIS_NAT_MAP",
    "REDIS_PASS",
    "REDIS_SENTINEL_PASS",
)

#: The longest BLOCK any reader may ask for (parity with the TS ``MAX_BLOCK_MS``).
MAX_BLOCK_MS = 5_000


class RedisSpecError(ValueError):
    """The Redis connection spec is inconsistent. Raised at boot — never a silent fallback."""

    def __init__(self, message: str) -> None:
        super().__init__(f"Invalid Redis connection spec: {message}")


@dataclass(frozen=True)
class RedisEndpoint:
    host: str
    port: int


@dataclass(frozen=True)
class RedisConnectionSpec:
    mode: RedisMode
    #: standalone: the one data node · sentinel: the Sentinels · cluster: seed nodes.
    endpoints: tuple[RedisEndpoint, ...]
    #: standalone only: the service URL, handed to ``from_url`` unchanged.
    url: str | None = None
    sentinel_name: str | None = None
    username: str | None = None
    password: str | None = field(default=None, repr=False)
    #: Sentinel ACL user (sentinel only); None = AUTH as ``default`` with the password.
    sentinel_username: str | None = None
    sentinel_password: str | None = field(default=None, repr=False)
    tls: bool = False
    db: int = 0
    nat_map: Mapping[tuple[str, int], tuple[str, int]] | None = None


# ── parsing ───────────────────────────────────────────────────────────────────


def _clean(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def _port(raw: str, where: str) -> int:
    text = raw.strip()
    if not text.isdigit() or not 1 <= int(text) <= 65535:
        raise RedisSpecError(f'{where}: port "{raw}" must be an integer in 1..65535')
    return int(text)


def _endpoint(raw: str, default_port: int, where: str) -> RedisEndpoint:
    entry = raw.strip()
    if not entry:
        raise RedisSpecError(f"{where}: empty endpoint")
    host, sep, port = entry.rpartition(":")
    if not sep:
        return RedisEndpoint(entry, default_port)
    if not host.strip():
        raise RedisSpecError(f'{where}: endpoint "{entry}" has no host')
    return RedisEndpoint(host.strip(), _port(port, where))


def _endpoints(raw: str | None, default_port: int) -> tuple[RedisEndpoint, ...]:
    value = _clean(raw)
    if not value:
        return ()
    return tuple(
        _endpoint(part, default_port, "REDIS_ENDPOINTS")
        for part in value.split(",")
        if part.strip()
    )


def _nat_map(raw: str | None) -> dict[tuple[str, int], tuple[str, int]] | None:
    value = _clean(raw)
    if not value:
        return None
    mapping: dict[tuple[str, int], tuple[str, int]] = {}
    for pair in value.split(","):
        if not pair.strip():
            continue
        parts = pair.split("=")
        if len(parts) != 2 or ":" not in parts[0] or not parts[1].strip():
            raise RedisSpecError(
                f'REDIS_NAT_MAP: entry "{pair.strip()}" must be "fromHost:port=toHost:port"'
            )
        source = _endpoint(parts[0], _DEFAULT_REDIS_PORT, "REDIS_NAT_MAP")
        target = _endpoint(parts[1], _DEFAULT_REDIS_PORT, "REDIS_NAT_MAP")
        mapping[(source.host, source.port)] = (target.host, target.port)
    return mapping or None


def _mode(raw: str | None) -> RedisMode:
    value = (_clean(raw) or "standalone").lower()
    if value not in _MODES:
        raise RedisSpecError(f'REDIS_MODE "{raw}" must be one of {", ".join(_MODES)}')
    return value  # type: ignore[return-value]


def _secret(name: str, environ: Mapping[str, str], use_provenance: bool) -> str | None:
    """Host env > Vault Agent file > env file; the ``CHANGE_ME`` placeholder is absent."""

    def filled(value: str | None) -> str | None:
        v = _clean(value)
        return None if v is None or is_placeholder(v) else v

    in_env = environ.get(name)
    from_file_injection = use_provenance and in_env is not None and is_file_injected(name)
    if in_env is not None and not from_file_injection:
        return filled(in_env)
    secrets_dir = Path(
        (environ.get(SECRETS_DIR_ENV_VAR) or "").strip() or DEFAULT_SECRETS_DIR
    ).expanduser()
    secret_file = secrets_dir / name
    if secret_file.is_file():
        return filled(secret_file.read_text(encoding="utf-8"))
    return filled(in_env)


def redis_spec_from_env(
    url: str | None = None,
    *,
    environ: Mapping[str, str] | None = None,
) -> RedisConnectionSpec:
    """Build the spec. ``url`` is the service's own Redis URL (``settings.redis_url``).

    With ``REDIS_MODE`` unset (standalone) the URL is used exactly as before — the
    spec only records it. In sentinel/cluster mode the URL still supplies the db
    index, the username and a password fallback; the addresses come from
    ``REDIS_ENDPOINTS``.
    """
    env: Mapping[str, str] = os.environ if environ is None else environ
    use_provenance = environ is None
    mode = _mode(env.get("REDIS_MODE"))

    service_url = _clean(url) or _clean(env.get("REDIS_URL"))
    if service_url is None:
        host = _clean(env.get("REDIS_HOST")) or "localhost"
        port = _clean(env.get("REDIS_PORT")) or str(_DEFAULT_REDIS_PORT)
        service_url = f"redis://{host}:{_port(port, 'REDIS_PORT')}"
    parsed = urlsplit(service_url)
    url_password = unquote(parsed.password) if parsed.password else None
    url_username = unquote(parsed.username) if parsed.username else None
    db_text = parsed.path.lstrip("/")
    db = int(db_text) if db_text.isdigit() else 0
    tls = parsed.scheme == "rediss" or (_clean(env.get("REDIS_TLS")) or "").lower() in _TRUTHY

    if mode == "standalone":
        return RedisConnectionSpec(
            mode=mode,
            endpoints=(
                RedisEndpoint(parsed.hostname or "localhost", parsed.port or _DEFAULT_REDIS_PORT),
            ),
            url=service_url,
            username=url_username,
            password=url_password,
            tls=tls,
            db=db,
        )

    default_port = _DEFAULT_SENTINEL_PORT if mode == "sentinel" else _DEFAULT_REDIS_PORT
    endpoints = _endpoints(env.get("REDIS_ENDPOINTS"), default_port)
    if not endpoints:
        raise RedisSpecError(f"REDIS_ENDPOINTS is required when REDIS_MODE={mode}")
    nat_map = _nat_map(env.get("REDIS_NAT_MAP"))
    password = _secret("REDIS_PASS", env, use_provenance) or url_password

    if mode == "sentinel":
        name = _clean(env.get("REDIS_SENTINEL_NAME"))
        if not name:
            raise RedisSpecError("REDIS_SENTINEL_NAME is required when REDIS_MODE=sentinel")
        return RedisConnectionSpec(
            mode=mode,
            endpoints=endpoints,
            sentinel_name=name,
            username=url_username,
            password=password,
            sentinel_username=_clean(env.get("REDIS_SENTINEL_USERNAME")),
            sentinel_password=_secret("REDIS_SENTINEL_PASS", env, use_provenance),
            tls=tls,
            db=db,
            nat_map=nat_map,
        )

    return RedisConnectionSpec(
        mode=mode,
        endpoints=endpoints,
        username=url_username,
        password=password,
        tls=tls,
        nat_map=nat_map,
    )


def describe_redis_target(spec: RedisConnectionSpec) -> dict[str, Any]:
    """A log-safe description (never a password)."""
    described: dict[str, Any] = {
        "mode": spec.mode,
        "endpoints": ",".join(f"{e.host}:{e.port}" for e in spec.endpoints),
    }
    if spec.sentinel_name:
        described["sentinel_name"] = spec.sentinel_name
    described["tls"] = spec.tls
    return described


# ── redis-py#3874 workaround ──────────────────────────────────────────────────


class ReResolvingSentinelConnection(AsyncSentinelManagedConnection):
    """Asyncio Sentinel connection that asks Sentinel for the master on EVERY reconnect.

    redis-py#3874: ``send_packed_command`` reconnects through
    ``connect_check_health(retry_socket_connect=True)``, which retries ``_connect()``
    against the cached (pre-failover) address. Route that path through
    ``connect()`` → ``_connect_retry()``, which re-resolves; ``connect_to()`` still
    lands in the base implementation (``retry_socket_connect=False``).
    """

    async def connect_check_health(
        self, check_health: bool = True, retry_socket_connect: bool = True
    ) -> None:
        if retry_socket_connect and not self.is_connected:
            await self.connect()  # type: ignore[no-untyped-call, unused-ignore]
            return
        await super().connect_check_health(
            check_health=check_health, retry_socket_connect=retry_socket_connect
        )


class ReResolvingSentinelSSLConnection(ReResolvingSentinelConnection, AsyncSSLConnection):
    pass


class ReResolvingSyncSentinelConnection(SyncSentinelManagedConnection):
    """The same workaround for the sync client (the Dramatiq broker)."""

    def connect_check_health(
        self, check_health: bool = True, retry_socket_connect: bool = True
    ) -> None:
        if retry_socket_connect and not self._sock:
            self.connect()  # type: ignore[no-untyped-call, unused-ignore]
            return
        super().connect_check_health(
            check_health=check_health, retry_socket_connect=retry_socket_connect
        )


class ReResolvingSyncSentinelSSLConnection(ReResolvingSyncSentinelConnection, SyncSSLConnection):
    pass


# ── factories ─────────────────────────────────────────────────────────────────


def _role_defaults(role: str) -> dict[str, Any]:
    if role in ("blocking-reader", "pubsub"):
        # No socket_timeout, set EXPLICITLY: redis-py 8 gives an asyncio connection 5 s when the
        # pool passes none, which equals the 5 s XREADGROUP/XREAD BLOCK, so every quiet read timed
        # out client-side and redis-py dropped the connection (TASK-1184 W8 A9, lab caveat #79:
        # one reconnect per live session every ~4 s). A socket_timeout in the URL still wins.
        # health_check_interval detects a silently dropped connection on the next command.
        return {"socket_timeout": None, "health_check_interval": 30}
    return {}


def _remap(
    nat_map: Mapping[tuple[str, int], tuple[str, int]] | None,
) -> Callable[[tuple[str, int]], tuple[str, int]] | None:
    if not nat_map:
        return None
    table = dict(nat_map)
    return lambda address: table.get((address[0], int(address[1])), address)


def _sentinel_kwargs(spec: RedisConnectionSpec, kwargs: Mapping[str, Any]) -> dict[str, Any]:
    sentinel_kwargs: dict[str, Any] = {k: v for k, v in kwargs.items() if k.startswith("socket_")}
    if spec.sentinel_username:
        sentinel_kwargs["username"] = spec.sentinel_username
    if spec.sentinel_password:
        sentinel_kwargs["password"] = spec.sentinel_password
    if spec.tls:
        sentinel_kwargs["ssl"] = True
    return sentinel_kwargs


def _data_kwargs(spec: RedisConnectionSpec) -> dict[str, Any]:
    data: dict[str, Any] = {}
    if spec.password:
        data["password"] = spec.password
    if spec.username:
        data["username"] = spec.username
    return data


def create_redis(
    spec: RedisConnectionSpec,
    role: AsyncRole = "command",
    **overrides: Any,
) -> AsyncRedis | AsyncRedisCluster:
    """An asyncio client for one role. ``overrides`` win over the role defaults
    (``decode_responses``, timeouts, ``retry_on_timeout``, …). Opens no socket."""
    if role not in _ASYNC_ROLES:
        raise RedisSpecError(f'unknown async role "{role}" (one of {", ".join(_ASYNC_ROLES)})')
    kwargs = {**_role_defaults(role), **overrides}

    if spec.mode == "standalone":
        return _aioredis.from_url(_require(spec.url, "url"), **kwargs)

    if spec.mode == "sentinel":
        sentinel = AsyncSentinel(  # type: ignore[no-untyped-call, unused-ignore]
            [(e.host, e.port) for e in spec.endpoints],
            sentinel_kwargs=_sentinel_kwargs(spec, kwargs),
            force_master_ip=None,
        )
        if spec.nat_map:
            _install_nat_map(sentinel, spec.nat_map)
        client = sentinel.master_for(
            _require(spec.sentinel_name, "sentinel_name"),
            redis_class=AsyncRedis,
            connection_class=(
                ReResolvingSentinelSSLConnection if spec.tls else ReResolvingSentinelConnection
            ),
            db=spec.db,
            **_data_kwargs(spec),
            **kwargs,
        )
        return cast(AsyncRedis, client)

    return AsyncRedisCluster(
        startup_nodes=[AsyncClusterNode(e.host, e.port) for e in spec.endpoints],
        ssl=spec.tls,
        address_remap=_remap(spec.nat_map),
        **_data_kwargs(spec),
        **kwargs,
    )


def create_sync_redis(
    spec: RedisConnectionSpec, role: SyncRole = "broker", **overrides: Any
) -> SyncRedis:
    """A sync client — the Dramatiq ``RedisBroker(client=...)`` / ``RedisBackend(client=...)``."""
    if role not in _SYNC_ROLES:
        raise RedisSpecError(f'unknown sync role "{role}" (one of {", ".join(_SYNC_ROLES)})')
    if spec.mode == "standalone":
        return _redis.from_url(_require(spec.url, "url"), **overrides)
    if spec.mode == "cluster":
        raise RedisSpecError(
            "the sync broker role does not support REDIS_MODE=cluster: Dramatiq's Lua touches "
            "unrelated keys (CROSSSLOT); batch moves to Temporal in W5"
        )
    sentinel = SyncSentinel(  # type: ignore[no-untyped-call, unused-ignore]
        [(e.host, e.port) for e in spec.endpoints],
        sentinel_kwargs=_sentinel_kwargs(spec, overrides),
    )
    if spec.nat_map:
        _install_nat_map(sentinel, spec.nat_map)
    client = sentinel.master_for(  # type: ignore[no-untyped-call, unused-ignore]
        _require(spec.sentinel_name, "sentinel_name"),
        redis_class=SyncRedis,
        connection_class=(
            ReResolvingSyncSentinelSSLConnection if spec.tls else ReResolvingSyncSentinelConnection
        ),
        db=spec.db,
        **_data_kwargs(spec),
        **overrides,
    )
    return cast(SyncRedis, client)


def _require(value: str | None, name: str) -> str:
    if value is None:
        raise RedisSpecError(f"{name} is required for this mode")
    return value


def _install_nat_map(sentinel: Any, nat_map: Mapping[tuple[str, int], tuple[str, int]]) -> None:
    """Translate the master address Sentinel announces into one this process can reach."""
    remap = _remap(nat_map)
    if remap is None:
        return
    original = sentinel.check_master_state

    def check_master_state(state: dict[str, Any], service_name: str) -> bool:
        if "ip" in state and "port" in state:
            host, port = remap((state["ip"], int(state["port"])))
            state["ip"], state["port"] = host, port
        return bool(original(state, service_name))

    sentinel.check_master_state = check_master_state


# ── blocking-reader helpers ───────────────────────────────────────────────────


def finite_block_ms(requested: int | float | None, cap: int = MAX_BLOCK_MS) -> int:
    """A finite BLOCK: ``0``/negative/``None`` (block forever) become the cap."""
    if requested is None or requested <= 0:
        return cap
    return int(min(requested, cap))


def is_nogroup_error(error: BaseException) -> bool:
    """``NOGROUP``: the stream or group is gone (failover to a replica that never saw it,
    a trimmed stream) — recreate the group with MKSTREAM and resume."""
    return "NOGROUP" in str(error).upper()

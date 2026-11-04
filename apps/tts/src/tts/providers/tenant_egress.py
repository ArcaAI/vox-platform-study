"""TASK-1150 — the egress guard for a TENANT-chosen address, shared by the TTS adapters.

A tenant row (``connection.funding == 'tenant'``) names an address the platform did not choose, so
before any byte leaves for it the target must pass the platform egress policy
(``hope_runtime_models.egress``): ``public_only``, widened only by the exact private hosts the
platform wrote into the tenant's allow-list. A platform row is in-cluster by design and is never
checked here.

The allow-list reaches this service on the credential entry, beside the key, as
``egress_allowed_private_hosts`` — a comma/space separated string, because the entry is
``dict[str, str]`` on both transports (``SpeechRequest.provider_overrides`` and the WS init frame).

Each adapter builds its own client over ``make_guarded_transport`` from its own module namespace
(so a test can stand in for the transport where the adapter looks it up); this module holds only
the pure decisions they share.
"""

from __future__ import annotations

import re
from typing import Any

#: The key on a ``provider_overrides`` entry that carries the tenant's allow-listed private hosts.
ALLOWED_PRIVATE_HOSTS_KEY = "egress_allowed_private_hosts"

_SEPARATORS = re.compile(r"[,\s]+")
#: One DNS label: what a cloud region is, and the only shape that cannot change the host an
#: ``https://{region}.<vendor suffix>`` URL resolves to.
_REGION_LABEL = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")


def private_hosts_from(override: dict[str, str]) -> list[str]:
    """The tenant's allow-listed private hosts carried on this credential entry, or ``[]``."""
    raw = override.get(ALLOWED_PRIVATE_HOSTS_KEY) or ""
    return [host for host in _SEPARATORS.split(raw.strip()) if host]


def is_tenant_funded(candidate: Any) -> bool:
    """Whether the connection that serves ``candidate`` is the tenant's own row."""
    connection = getattr(candidate, "connection", None)
    return connection is not None and connection.funding == "tenant"


def region_is_a_dns_label(region: str) -> bool:
    """Whether ``region`` is a single DNS label (``eastus``, ``centralindia``)."""
    return bool(_REGION_LABEL.fullmatch(region))

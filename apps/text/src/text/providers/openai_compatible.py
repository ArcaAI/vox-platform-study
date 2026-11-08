"""An OpenAI-wire endpoint under the `openai-compatible` key: a tenant's own (TASK-1150), or a
self-hosted server the platform registered as a SYSTEM connection (TASK-1166).

Everything is inherited from `OpenAICompatProvider`, including the guarded client a tenant row
gets. This class exists for the identity: spans, stats and metrics name it, and the older
`openai_compat` key keeps meaning the portability adapter for platform-run engines.

The two tiers differ on one point only. A tenant row (`funding = 'tenant'`) is egress-guarded,
because a tenant chose its address. A SYSTEM row (`funding = 'platform'`) is platform-operated and
may be an in-cluster Service, so it is not (TASK-1166 A-2). Neither one ever receives the
platform's env identity (`strips_platform_identity_always`): on both tiers the server is a third
party to the platform's own accounts.

Locality is deliberately not decided here. The id is on neither list in `core/locality.py`: the
gateway stamps `local` from the model row, and an unstamped call stays cloud and is pseudonymized.
"""

from __future__ import annotations

from text.providers.base import CredentialPosture
from text.providers.openai_compat import OpenAICompatProvider


class OpenAICompatibleProvider(OpenAICompatProvider):
    """Sends `Authorization` with the connection's key, and no platform header, on either tier."""

    credential_posture = CredentialPosture.SELF_HOST
    strips_platform_identity_always = True

    def __init__(self) -> None:
        super().__init__(
            provider_name="openai-compatible",
            display_name="OpenAI-Compatible Endpoint",
        )

"""A tenant's own OpenAI-wire endpoint (TASK-1150), under the `openai-compatible` key.

Everything is inherited from `OpenAICompatProvider`, including the guarded client a tenant row
gets. This class exists for the identity: spans, stats and metrics name it, and the older
`openai_compat` key keeps meaning the portability adapter for platform-run engines.

Locality is deliberately not decided here. The id is on neither list in `core/locality.py`: the
gateway stamps `local` from the model row, and an unstamped call stays cloud and is pseudonymized.
"""

from __future__ import annotations

from text.providers.base import CredentialPosture
from text.providers.openai_compat import OpenAICompatProvider


class OpenAICompatibleProvider(OpenAICompatProvider):
    """Sends `Authorization` with the tenant's key, and no platform header."""

    credential_posture = CredentialPosture.SELF_HOST

    def __init__(self) -> None:
        super().__init__(
            provider_name="openai-compatible",
            display_name="OpenAI-Compatible Endpoint",
        )

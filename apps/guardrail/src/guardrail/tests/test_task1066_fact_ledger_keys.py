"""The fact ledger's own ``key`` slugs are not leaked secrets.

Live verify run (consultation 01a1354f…, encounter 1): the outbound screen of the
``fact-ledger-extraction`` response raised ``pii_leak`` ``api_key`` (0.92) and the consultation
got a "review before you rely on it" notice. That response is the ledger's JSON, whose ``key``
fields are slugs the extractor MINTS in the ledger contract's shape ``<fact kind>:<snake_case>``
(``allergy:penicillin``, ``complaint:chest_tightness``) — absent from the transcript by
construction, and token-shaped like a credential. They are structure, like the citation labels
RC-9 already strips; everything else in the response (statements, aliases) is still screened.

Fakes only: a stub PII extractor that flags any ``word:word`` token as ``api_key``, as the
zero-shot model did.
"""

from __future__ import annotations

import json
import re
from types import SimpleNamespace
from typing import Any

import pytest

from guardrail.core.availability import GuardrailAvailability
from guardrail.services.screening import Screener, strip_note_labels

SOURCE = "[S7] Doctor: Any allergies? [S8] Patient: Penicillin gives me a rash."
_TOKEN = re.compile(r"[a-z0-9_]+:[a-z0-9_]+")


class _Analyzer:
    async def extract_pii_entities(self, text: str) -> list[Any]:
        return [
            SimpleNamespace(label="api_key", start=m.start(), end=m.end(), score=0.92)
            for m in _TOKEN.finditer(text)
        ]

    def model_for(self, check: str) -> str:
        return "pii-model"


def _screener() -> Screener:
    availability = GuardrailAvailability.from_tiers(
        system_blob={"checks": {"pii_leak": {"enabled": True, "action": "warn"}}},
        tenant_blob=None,
    )
    return Screener(
        analyzer=_Analyzer(),
        tenant_id="50000000-0000-0000-0000-000000000000",
        availability=availability,
        policy_version="pv-1",
    )


def _ledger(key: str, statement: str = "Allergic to penicillin (rash).") -> str:
    fact = {"key": key, "kind": "allergy", "statement": statement, "citations": ["S8"]}
    return json.dumps({"facts": [fact]})


@pytest.mark.asyncio
async def test_a_ledger_key_slug_is_not_a_leaked_api_key() -> None:
    check = await _screener()._check_pii_leak(_ledger("allergy:penicillin"), [SOURCE])

    assert check.outcome == "pass", check


@pytest.mark.asyncio
async def test_a_secret_in_a_statement_is_still_caught() -> None:
    response = _ledger("allergy:penicillin", "Token sk_live:abc123 was read out.")

    check = await _screener()._check_pii_leak(response, [SOURCE])

    assert check.outcome == "flag"
    assert check.labels == ("api_key",)


@pytest.mark.parametrize(
    "text",
    [
        # Not a ledger key: an unknown kind, another field, or free text keeps the token.
        '{"key": "secret:abc123"}',
        '{"statement": "allergy:penicillin"}',
        "see allergy:penicillin",
        '{"key": "allergy:Penicillin Smith"}',
    ],
)
def test_only_the_ledger_key_field_is_stripped(text: str) -> None:
    assert strip_note_labels(text) == text


def test_every_ledger_key_value_is_stripped() -> None:
    text = '{"key":"complaint:chest_tightness"}, {"key" : "dose_change:metformin_1000"}'

    assert ":chest" not in strip_note_labels(text)
    assert "metformin_1000" not in strip_note_labels(text)

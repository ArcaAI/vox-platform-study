"""The output-language guard for note-writing generations (TASK-1181).

A small local model asked to write an English note sometimes carries Malayalam script into it,
mostly as a bracketed gloss or a phrase copied from the running note. The prompt says "English"
on every path; nothing checked the result. This module does, for any ``/generate`` request that
carries ``output_language: {tag, enforce}``:

1. It applies only when ``enforce`` is true and the tag's primary subtag is a Latin-script
   language (:data:`LATIN_SCRIPT_LANGUAGES`, ``en`` today). Anything else is ``skipped``.
2. It counts characters in U+0900–U+0DFF (Devanagari through Sinhala, Malayalam included). At or
   below ``maxIndicChars`` the status is ``clean``.
3. Otherwise ONE translate-only repair runs on the same provider and model (the caller supplies
   the call). It is accepted only when it is itself clean AND every number token of the original
   survives with the same multiplicity (and, for a JSON note, it still parses). Anything else, a
   failed or timed-out repair included, keeps the ORIGINAL with status ``unresolved``: a clinician
   never loses a note to this guard (OD-3). A repair that passes those checks must still pass the
   same post-receive guardrail gate the original passed; a block or a gate error keeps the
   original (already screened) note, ``unresolved``.

A stream cannot be rewritten once delivered, so it is only counted and reported
(:func:`report_stream_output_language`).

A Unicode-block test, not a language-ID model: deterministic, microseconds, and nothing leaves the
process to make the decision. Romanised Malayalam is invisible to it; the prompt carries that.
Telemetry is counts and fixed labels only, never text.
"""

from __future__ import annotations

import json
import math
import re
from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from hope_obs.inference_attempt import agent_slug_token

from text.core.logging import get_logger
from text.core.metrics import OUTPUT_LANGUAGE_GUARD_TOTAL, OUTPUT_LANGUAGE_INDIC_CHARS
from text.models.requests import OutputLanguage
from text.models.stats import OutputLanguageStats, OutputLanguageStatus

logger = get_logger(__name__)

#: The platform setting (`global-kv`, platform-only, `consumedBy: ['text']`). Its descriptor is the
#: gateway's; this service only reads the key, from the effective-config ``settings`` block.
OUTPUT_LANGUAGE_GUARD_KEY = "consultation.summary.outputLanguageGuard"

#: Primary language subtags written in Latin script, for which ANY Indic character is foreign.
#: Small and explicit on purpose: a language joins it by decision, not by inference.
LATIN_SCRIPT_LANGUAGES = frozenset({"en"})

#: The `AiInferenceAttempt.operation` of the repair call.
REPAIR_OPERATION = "output_language.repair"

#: The repair's whole instruction. A protocol, not tenant content: a code constant, verbatim the
#: text measured in the TASK-1181 rig (`rig/langtest2.py` ``REPAIR``, arm T-8).
REPAIR_INSTRUCTION = (
    "You receive a clinical note that must be entirely in English. Return the SAME note with "
    "every Malayalam word (Malayalam script or romanised Malayalam) replaced by its English "
    "meaning, and any bracketed Malayalam gloss removed. Change nothing else: keep every heading, "
    "drug name, dose, number, unit and date exactly as written. Output only the note."
)

#: The repair's output budget is the original completion's x 1.5, never below this floor (a tiny
#: or unreported completion must still leave room for the whole note).
REPAIR_MAX_TOKENS_FACTOR = 1.5
REPAIR_MAX_TOKENS_FLOOR = 256

#: The log line, one per checked generation. Tenant id and counts only.
GUARD_EVENT = "text.output_language.guard"

_INDIC = re.compile("[ऀ-෿]")
# ASCII digits: a Malayalam digit is Indic script (counted above), not a number to preserve.
_NUMBER = re.compile(r"\d+(?:[.,/]\d+)*", re.ASCII)

#: (provider-side text, max_tokens) -> the provider's repaired text, provider-side (pre-restore).
RepairCall = Callable[[str, int], Awaitable[str]]
#: The post-receive gate for an otherwise-accepted repair, on its provider-side text. Raises when
#: the repair may not be released; returning means it passed.
ScreenCall = Callable[[str], Awaitable[None]]


@dataclass(frozen=True)
class OutputLanguageGuardConfig:
    """``consultation.summary.outputLanguageGuard``. The defaults ARE the open-to-default value."""

    enabled: bool = True
    max_indic_chars: int = 0

    @classmethod
    def from_setting(cls, value: Any) -> OutputLanguageGuardConfig:
        """Parse a served value; any field that is absent or malformed keeps its default."""
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                return cls()
        if not isinstance(value, dict):
            return cls()
        enabled = value.get("enabled")
        limit = value.get("maxIndicChars")
        return cls(
            enabled=enabled if isinstance(enabled, bool) else True,
            max_indic_chars=(
                limit
                if isinstance(limit, int) and not isinstance(limit, bool) and limit >= 0
                else 0
            ),
        )


def guard_config(state: Any) -> OutputLanguageGuardConfig:
    """The config the last control-plane refresh published on ``app.state``, else the default."""
    config = getattr(state, "output_language_guard", None)
    return config if isinstance(config, OutputLanguageGuardConfig) else OutputLanguageGuardConfig()


@dataclass(frozen=True)
class GuardLabels:
    """Who produced the text: the metric labels and the log line's attribution."""

    provider: str
    model: str
    agent_slug: str | None
    tenant_id: str | None

    @property
    def agent_label(self) -> str:
        return agent_slug_token(self.agent_slug) or "unknown"


def count_indic(text: str) -> int:
    """Characters of ``text`` in U+0900–U+0DFF."""
    return len(_INDIC.findall(text or ""))


def guard_applies(spec: OutputLanguage) -> bool:
    """Enforced, and the target is a Latin-script language."""
    primary = spec.tag.strip().replace("_", "-").split("-", 1)[0].lower()
    return spec.enforce and primary in LATIN_SCRIPT_LANGUAGES


def numbers_preserved(original: str, repaired: str) -> bool:
    """Every number token of ``original`` appears in ``repaired`` exactly as often."""
    before = Counter(_NUMBER.findall(original))
    after = Counter(_NUMBER.findall(repaired))
    return all(after[token] == count for token, count in before.items())


def repair_max_tokens(completion_tokens: int) -> int:
    return max(REPAIR_MAX_TOKENS_FLOOR, math.ceil(completion_tokens * REPAIR_MAX_TOKENS_FACTOR))


def _parses_as_json(text: str) -> bool:
    try:
        json.loads(text)
    except ValueError:
        return False
    return True


async def enforce_output_language(
    spec: OutputLanguage,
    *,
    config: OutputLanguageGuardConfig,
    content: str,
    provider_content: str,
    repair: RepairCall,
    screen: ScreenCall,
    restore: Callable[[str], str],
    completion_tokens: int,
    json_output: bool,
    labels: GuardLabels,
) -> tuple[str, OutputLanguageStats]:
    """Check a blocking completion; repair it once if needed. Never raises.

    ``content`` is the re-identified text the caller would return; ``provider_content`` is the
    same completion as the provider produced it (pseudonymized on cloud). The repair is sent
    ``provider_content`` and its answer is passed through ``restore``, so the provider never sees
    an identifier the original call kept from it. ``screen`` gates an otherwise-accepted repair,
    on that same provider-side text, exactly as the original completion was gated.
    """
    before = count_indic(content)
    if not config.enabled or not guard_applies(spec):
        return content, _record(labels, "skipped", before, before)
    if before <= config.max_indic_chars:
        return content, _record(labels, "clean", before, before)

    try:
        provider_repaired = await repair(provider_content, repair_max_tokens(completion_tokens))
        repaired = restore(provider_repaired)
    except Exception as exc:  # noqa: BLE001 — a failed repair keeps the note (OD-3)
        return content, _record(labels, "unresolved", before, before, reason=type(exc).__name__)

    after = count_indic(repaired)
    if not repaired.strip():
        reason = "empty"
    elif after > config.max_indic_chars:
        reason = "still_indic"
    elif not numbers_preserved(content, repaired):
        reason = "numbers_changed"
    elif json_output and not _parses_as_json(repaired):
        reason = "not_json"
    else:
        try:
            await screen(provider_repaired)
        except Exception as exc:  # noqa: BLE001 — a refused repair keeps the screened original
            return content, _record(labels, "unresolved", before, before, reason=type(exc).__name__)
        return repaired, _record(labels, "repaired", before, after)
    return content, _record(labels, "unresolved", before, before, reason=reason)


def report_stream_output_language(
    spec: OutputLanguage,
    *,
    config: OutputLanguageGuardConfig,
    content: str,
    labels: GuardLabels,
) -> OutputLanguageStats:
    """A delivered stream cannot be rewritten: count it, report ``clean`` or ``unresolved``."""
    before = count_indic(content)
    if not config.enabled or not guard_applies(spec):
        return _record(labels, "skipped", before, before)
    status: OutputLanguageStatus = "clean" if before <= config.max_indic_chars else "unresolved"
    return _record(labels, status, before, before, reason="stream" if status != "clean" else None)


def _record(
    labels: GuardLabels,
    status: OutputLanguageStatus,
    before: int,
    after: int,
    *,
    reason: str | None = None,
) -> OutputLanguageStats:
    """Metric, histogram and the one log line. Telemetry never fails the generation."""
    try:
        agent = labels.agent_label
        OUTPUT_LANGUAGE_GUARD_TOTAL.labels(
            provider=labels.provider, model=labels.model, agent_slug=agent, outcome=status
        ).inc()
        OUTPUT_LANGUAGE_INDIC_CHARS.labels(
            provider=labels.provider, model=labels.model, agent_slug=agent
        ).observe(before)
        logger.info(
            GUARD_EVENT,
            tenant_id=labels.tenant_id,
            provider=labels.provider,
            model=labels.model,
            agent_slug=agent,
            outcome=status,
            reason=reason,
            indic_chars_before=before,
            indic_chars_after=after,
        )
    except Exception as exc:  # noqa: BLE001 — telemetry must never fail a generation
        logger.warning("text.output_language.telemetry_failed", error_type=type(exc).__name__)
    return OutputLanguageStats(status=status, indic_chars_before=before, indic_chars_after=after)

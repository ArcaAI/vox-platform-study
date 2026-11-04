"""PHI-safe telemetry CI guard.

Static allow-list test: cheap, CI-stable, no OTel runtime needed. Scans the
`text` source tree for `gen_ai.*` attribute-name string literals -- the OTel
GenAI semantic-convention namespace Text stamps onto spans
(`core/observability.py` + `providers/*.py`; grepping the whole monorepo for
`gen_ai\\.` shows these are the ONLY `gen_ai.*` call-sites in HOPE today,
research-findings.md -- and asserts every one found is on an explicit
ALLOW-LIST.

An allow-list (not a deny-list) fails closed: a deny-list only catches names
someone thought to ban in advance, but a NEW `gen_ai.*` attribute added later
by an unrelated change would silently pass a deny-only check. Here it fails
the build until a human adds it to `ALLOWED_GEN_AI_ATTRIBUTES` -- which is the
point where research-findings.md 's content-bearing list gets checked.
"""

from __future__ import annotations

import re
from pathlib import Path

# The complete set of gen_ai.* attribute names Text is allowed to stamp onto
# spans today (verified against core/observability.py + providers/*.py).
# Adding a new one is a deliberate, reviewed decision -- confirm it is NOT
# content-bearing (research-findings.md before adding it here.
ALLOWED_GEN_AI_ATTRIBUTES = frozenset(
    {
        # Span NAMES (the string passed to `tracer.start_as_current_span(...)`
        # in every `providers/*.py`) -- operation identifiers, not attribute
        # keys, and carry no value at all, so they cannot be content-bearing.
        # Included here because the scan below matches every `gen_ai.*`
        # string literal, not attribute-set calls specifically.
        "gen_ai.generate",
        # TASK-1069 R-1: an outcome enum (retrying|recovered|failed), never content.
        "gen_ai.reasoning.budget_exhausted",
        "gen_ai.generate_stream",
        # Span attribute keys.
        "gen_ai.system",
        "gen_ai.request.model",
        "gen_ai.operation.name",
        "gen_ai.request.temperature",
        "gen_ai.request.max_tokens",
        "gen_ai.usage.input_tokens",
        "gen_ai.usage.output_tokens",
        "gen_ai.response.finish_reason",
        "gen_ai.response.finish_reasons",
        # TASK-970 — the reasoning posture an engine could not honour
        # (`core/reasoning.record_unenforceable`). Reviewed and NOT
        # content-bearing: `enabled` is a bool, `effort` is one of the four
        # closed rungs minimal|low|medium|high, and `unenforceable` is one of
        # three module-level reason constants. None of the three can carry a
        # prompt, a completion, or any request-derived string.
        "gen_ai.request.reasoning.enabled",
        "gen_ai.request.reasoning.effort",
        "gen_ai.request.reasoning.unenforceable",
    }
)

# Content-bearing attributes that must NEVER be stamped (research-findings.md
# / "Content-bearing attributes to never set"). Exact names plus the
# prefix families the OTel GenAI spec groups under "content".
BANNED_GEN_AI_ATTRIBUTES = frozenset(
    {
        "gen_ai.input.messages",
        "gen_ai.output.messages",
        "gen_ai.system_instructions",
    }
)
BANNED_GEN_AI_PREFIXES = ("gen_ai.prompt.", "gen_ai.completion.", "gen_ai.retrieval.")

_GEN_AI_ATTR_RE = re.compile(r'[\'"](gen_ai\.[A-Za-z0-9_.]+)[\'"]')

# TASK-1150 AC-33 — the attempt span, in every inference service. Ids, enums and numbers only.
# Reviewed: no name here can hold a prompt, a completion, a transcript or audio. A connection or a
# tenant id is deliberately absent. Every name is also on the Collector allow-list
# (docs/operations/telemetry-phi-guardrails.md §2), or the Collector drops it silently.
ALLOWED_INFERENCE_ATTEMPT_ATTRIBUTES = frozenset(
    {
        "hope.inference.attempt",  # the span's name and the attempt number
        "hope.inference.window_failure",  # STT's span name for one failed window (A-3)
        "hope.inference.tier",
        "hope.inference.candidate_kind",
        "hope.inference.operation",
        "hope.inference.provider",
        "hope.inference.locality",
        "hope.inference.funding_tier",
        "hope.inference.status",
        "hope.inference.error_class",
        "hope.inference.http_status",
        "hope.inference.ttft_ms",
        "hope.inference.total_ms",
    }
)
_INFERENCE_ATTR_RE = re.compile(r'[\'"](hope\.inference\.[A-Za-z0-9_.]+)[\'"]')
# apps/text/src/text/tests/unit/test_phi_safe_telemetry.py -> apps
_APPS_ROOT = Path(__file__).resolve().parents[5]
_ATTEMPT_EMITTERS = ("text", "stt", "tts", "nlp", "harness")

# apps/text/src/text/tests/unit/test_phi_safe_telemetry.py -> apps/text/src/text
_TEXT_SRC_ROOT = Path(__file__).resolve().parents[2]


def _iter_python_source_files() -> list[Path]:
    return [
        path
        for path in sorted(_TEXT_SRC_ROOT.rglob("*.py"))
        if "/tests/" not in path.as_posix() and "__pycache__" not in path.as_posix()
    ]


def _scan_gen_ai_attribute_literals() -> dict[str, list[Path]]:
    """Map each found `gen_ai.*` string literal to the file(s) it appears in."""
    found: dict[str, list[Path]] = {}
    for path in _iter_python_source_files():
        text = path.read_text(encoding="utf-8")
        for match in _GEN_AI_ATTR_RE.finditer(text):
            found.setdefault(match.group(1), []).append(path)
    return found


class TestAllowListIsInternallyConsistent:
    """Sanity checks on the allow-list itself, not the source scan."""

    def test_allow_list_contains_no_banned_exact_name(self):
        assert ALLOWED_GEN_AI_ATTRIBUTES.isdisjoint(BANNED_GEN_AI_ATTRIBUTES)

    def test_allow_list_contains_no_banned_prefix(self):
        for name in ALLOWED_GEN_AI_ATTRIBUTES:
            assert not name.startswith(BANNED_GEN_AI_PREFIXES), name


class TestNoContentBearingGenAiAttributesAreStamped:
    def test_scan_actually_found_the_known_call_sites(self):
        # A scan that silently matches zero files (e.g. after a source-tree
        # move/rename) would make every assertion below vacuously pass --
        # this pins the scan to something real.
        found = _scan_gen_ai_attribute_literals()
        assert "gen_ai.usage.input_tokens" in found
        assert "gen_ai.usage.output_tokens" in found
        assert "gen_ai.system" in found

    def test_every_stamped_attribute_is_allow_listed(self):
        found = _scan_gen_ai_attribute_literals()
        unexpected = {
            name: [str(p) for p in files]
            for name, files in found.items()
            if name not in ALLOWED_GEN_AI_ATTRIBUTES
        }
        assert not unexpected, (
            "Found gen_ai.* attribute name(s) not on the PHI-safe allow-list "
            "(docs/operations/telemetry-phi-guardrails.md): "
            f"{unexpected}. If this is a legitimate new attribute, add it to "
            "ALLOWED_GEN_AI_ATTRIBUTES only after confirming it is not "
            "content-bearing (research-findings.md §2)."
        )

    def test_no_banned_content_bearing_attribute_is_stamped(self):
        found = set(_scan_gen_ai_attribute_literals())
        exact_hits = found & BANNED_GEN_AI_ATTRIBUTES
        prefix_hits = {name for name in found if name.startswith(BANNED_GEN_AI_PREFIXES)}
        assert not exact_hits, f"Content-bearing gen_ai.* attribute(s) found: {exact_hits}"
        assert not prefix_hits, f"Content-bearing gen_ai.* attribute(s) found: {prefix_hits}"


class TestInferenceAttemptSpanAttributes:
    """TASK-1150 AC-33: the same fail-closed scan, over every service that emits an attempt span."""

    @staticmethod
    def _scan() -> dict[str, set[str]]:
        found: dict[str, set[str]] = {service: set() for service in _ATTEMPT_EMITTERS}
        # The span writer is shared (`hope_obs.inference_attempt`), so every service answers for it.
        shared = _APPS_ROOT.parent / "packages" / "py-obs" / "src" / "hope_obs"
        names = set(_INFERENCE_ATTR_RE.findall((shared / "inference_attempt.py").read_text("utf-8")))
        for service in _ATTEMPT_EMITTERS:
            found[service].update(names)
            for path in sorted((_APPS_ROOT / service / "src").rglob("*.py")):
                if "/tests/" in path.as_posix():
                    continue
                found[service].update(_INFERENCE_ATTR_RE.findall(path.read_text(encoding="utf-8")))
        return found

    def test_every_service_that_emits_was_actually_scanned(self):
        # A moved tree would otherwise pass vacuously.
        for service, names in self._scan().items():
            assert "hope.inference.status" in names, service

    def test_every_attribute_is_allow_listed(self):
        for service, names in self._scan().items():
            assert names <= ALLOWED_INFERENCE_ATTEMPT_ATTRIBUTES, (
                service,
                names - ALLOWED_INFERENCE_ATTEMPT_ATTRIBUTES,
            )

    def test_the_collector_doc_lists_every_attribute(self):
        doc = (_APPS_ROOT.parent / "docs/operations/telemetry-phi-guardrails.md").read_text(
            encoding="utf-8"
        )
        missing = {name for name in ALLOWED_INFERENCE_ATTEMPT_ATTRIBUTES if name not in doc}
        assert not missing, missing

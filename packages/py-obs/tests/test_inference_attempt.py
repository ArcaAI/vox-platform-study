"""The attempt emitter (TASK-1150 C-6).

The whole contract with its caller is that it can never hurt the call it reports on: it does not
block, it does not raise, and under pressure it loses the oldest rows and says how many. The field
list is pinned to the gateway DTO through the fixture in ``tests/contracts/``.
"""

from __future__ import annotations

import dataclasses
import json
import threading
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest

from hope_obs import inference_attempt
from hope_obs.inference_attempt import (
    AttemptEmitter,
    InferenceAttempt,
    configure_attempt_emitter,
    dropped_attempts,
    record_attempt,
    shutdown_attempt_emitter,
)

_FIXTURE_PATH = next(
    p / "tests/contracts/inference-attempt-fields.fixture.json"
    for p in Path(__file__).resolve().parents
    if (p / "tests/contracts/inference-attempt-fields.fixture.json").is_file()
)
FIXTURE = json.loads(_FIXTURE_PATH.read_text())

TENANT = "tenant-1"
Handler = Callable[[httpx.Request], httpx.Response]


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(part.capitalize() for part in rest)


def attempt(**overrides: object) -> InferenceAttempt:
    values: dict[str, object] = {
        "tenant_id": TENANT,
        "request_id": "req-1",
        "tier": 1,
        "candidate_kind": "primary",
        "attempt": 0,
        "service": "text",
        "operation": "generate",
        "provider": "openai-compatible",
        "started_at": datetime(2026, 11, 4, 10, 0, tzinfo=UTC),
        "status": "ok",
    }
    values.update(overrides)
    return InferenceAttempt(**values)  # type: ignore[arg-type]


class Recorder:
    """A gateway stub: answers from ``statuses`` in order, then 200, and keeps every request."""

    def __init__(self, *statuses: int) -> None:
        self.statuses = list(statuses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        status = self.statuses.pop(0) if self.statuses else 200
        return httpx.Response(status, json={})

    def rows(self, index: int = 0) -> list[dict[str, object]]:
        return json.loads(self.requests[index].content)["items"]


def make(handler: Handler, **kwargs: object) -> AttemptEmitter:
    """An emitter driven by hand: its thread never runs, so a test drains it with ``flush``."""
    return AttemptEmitter(
        gateway_url="http://gateway.test/api/v1",
        service="text",
        service_token="tok",  # noqa: S106
        transport=httpx.MockTransport(handler),
        autostart=False,
        **kwargs,  # type: ignore[arg-type]
    )


@pytest.fixture(autouse=True)
def reset_module_state() -> Iterator[None]:
    inference_attempt.reset_for_tests()
    yield
    inference_attempt.reset_for_tests()


class TestFieldContract:
    def test_fields_are_the_dto_fields(self) -> None:
        names = {f.name for f in dataclasses.fields(InferenceAttempt)}
        # `tenant_id` routes the row into the X-Tenant-Id header; it never travels in the body.
        assert {_camel(n) for n in names - {"tenant_id"}} == {
            *FIXTURE["required"],
            *FIXTURE["optional"],
            *FIXTURE["metadataFields"],
        }

    def test_required_fields_have_no_default(self) -> None:
        required = {
            _camel(f.name)
            for f in dataclasses.fields(InferenceAttempt)
            if f.default is dataclasses.MISSING
            and f.default_factory is dataclasses.MISSING
            and f.name != "tenant_id"
        }
        # `idempotencyKey` is required on the wire, and minted here.
        assert required == set(FIXTURE["required"]) - {"idempotencyKey"}

    def test_no_field_can_hold_clinical_content(self) -> None:
        for field in dataclasses.fields(InferenceAttempt):
            for banned in FIXTURE["bannedFieldFragments"]:
                assert banned not in field.name.lower()

    def test_vocabularies_and_patterns_match_the_fixture(self) -> None:
        assert list(inference_attempt.COMPUTE_SOURCES) == FIXTURE["computeSources"]
        assert list(inference_attempt.CANDIDATE_KINDS) == FIXTURE["candidateKinds"]
        assert list(inference_attempt.STATUSES) == FIXTURE["statuses"]
        assert list(inference_attempt.LOCALITIES) == FIXTURE["localities"]
        assert list(inference_attempt.FUNDING_TIERS) == FIXTURE["fundingTiers"]
        assert sorted(inference_attempt.DEPLOYMENTS) == sorted(FIXTURE["deployments"])
        assert inference_attempt.PATTERNS == FIXTURE["patterns"]
        assert inference_attempt.MAX_BATCH == FIXTURE["maxBatch"]


class TestDelivery:
    def test_posts_with_the_service_token_and_tenant(self) -> None:
        gateway = Recorder()
        emitter = make(gateway)

        emitter.record(attempt())
        emitter.flush()

        request = gateway.requests[0]
        assert str(request.url) == (
            "http://gateway.test/api/v1/internal/inference-attempts?service=text"
        )
        assert request.headers["X-Service-Token"] == "tok"
        assert request.headers["X-Tenant-Id"] == TENANT

    def test_accepts_a_gateway_url_without_the_api_prefix(self) -> None:
        gateway = Recorder()
        emitter = AttemptEmitter(
            gateway_url="http://gateway.test/",
            service="text",
            service_token="tok",  # noqa: S106
            transport=httpx.MockTransport(gateway),
            autostart=False,
        )
        emitter.record(attempt())
        emitter.flush()
        assert gateway.requests[0].url.path == "/api/v1/internal/inference-attempts"

    def test_serialises_camel_case_without_the_tenant_or_empty_fields(self) -> None:
        gateway = Recorder()
        emitter = make(gateway)

        emitter.record(attempt(total_ms=12, request_bytes=3_000_000_000))
        emitter.flush()

        row = gateway.rows()[0]
        assert row["requestId"] == "req-1"
        assert row["totalMs"] == 12
        assert row["requestBytes"] == 3_000_000_000
        assert row["startedAt"] == "2026-11-04T10:00:00.000Z"
        assert row["cpuSource"] == "unavailable"
        assert "tenantId" not in row and "tenant_id" not in row
        assert "ttftMs" not in row

    def test_normalises_a_start_time_to_utc(self) -> None:
        gateway = Recorder()
        emitter = make(gateway)
        ist = timezone(timedelta(hours=5, minutes=30))

        emitter.record(attempt(started_at=datetime(2026, 11, 4, 15, 30, tzinfo=ist)))
        emitter.flush()

        assert gateway.rows()[0]["startedAt"] == "2026-11-04T10:00:00.000Z"

    def test_splits_a_mixed_buffer_by_tenant(self) -> None:
        gateway = Recorder()
        emitter = make(gateway)

        emitter.record(attempt(tenant_id="a"))
        emitter.record(attempt(tenant_id="b"))
        emitter.flush()

        assert sorted(r.headers["X-Tenant-Id"] for r in gateway.requests) == ["a", "b"]

    def test_batches_at_the_batch_size(self) -> None:
        gateway = Recorder()
        emitter = make(gateway, batch_size=2)

        for _ in range(5):
            emitter.record(attempt())
        emitter.flush()

        assert [len(json.loads(r.content)["items"]) for r in gateway.requests] == [2, 2, 1]

    def test_a_batch_size_past_the_gateway_limit_is_refused_at_setup(self) -> None:
        with pytest.raises(ValueError, match="batch_size"):
            make(Recorder(), batch_size=FIXTURE["maxBatch"] + 1)

    def test_mints_one_idempotency_key_per_attempt(self) -> None:
        assert attempt().idempotency_key != attempt().idempotency_key


class TestRedelivery:
    @pytest.mark.parametrize("status", [429, 500, 503])
    def test_a_transient_answer_redelivers_the_same_keys(self, status: int) -> None:
        gateway = Recorder(status)
        emitter = make(gateway)

        emitter.record(attempt())
        emitter.flush()
        emitter.flush()

        assert len(gateway.requests) == 2
        assert gateway.rows(0)[0]["idempotencyKey"] == gateway.rows(1)[0]["idempotencyKey"]
        assert dropped_attempts() == {}

    def test_a_transport_error_is_transient_and_does_not_raise(self) -> None:
        calls: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            if len(calls) == 1:
                raise httpx.ConnectError("refused", request=request)
            return httpx.Response(200, json={})

        emitter = make(handler)
        emitter.record(attempt())
        emitter.flush()
        emitter.flush()

        assert len(calls) == 2
        assert dropped_attempts() == {}

    @pytest.mark.parametrize("status", [400, 401, 404, 413])
    def test_a_permanent_answer_drops_and_counts(self, status: int) -> None:
        gateway = Recorder(status)
        emitter = make(gateway)

        emitter.record(attempt())
        emitter.flush()
        emitter.flush()

        assert len(gateway.requests) == 1
        assert dropped_attempts() == {"rejected": 1}

    def test_backs_off_after_a_failure_and_recovers(self) -> None:
        emitter = make(Recorder(503), flush_interval_s=1.0, max_backoff_s=4.0)

        emitter.record(attempt())
        emitter.flush()
        assert emitter.next_wait_s() == 2.0
        emitter.record(attempt())
        emitter.flush()
        assert emitter.next_wait_s() == 1.0


class TestBounds:
    def test_drops_the_oldest_and_counts_them(self) -> None:
        gateway = Recorder()
        emitter = make(gateway, max_buffer=2)

        for request_id in ("first", "second", "third"):
            emitter.record(attempt(request_id=request_id))
        emitter.flush()

        assert [row["requestId"] for row in gateway.rows()] == ["second", "third"]
        assert dropped_attempts() == {"overflow": 1}

    def test_a_requeue_past_the_bound_drops_the_oldest(self) -> None:
        gateway = Recorder(503)
        emitter = make(gateway, max_buffer=2, batch_size=2)

        emitter.record(attempt(request_id="first"))
        emitter.record(attempt(request_id="second"))
        original_post = emitter._post  # noqa: SLF001

        def post_then_fill(tenant_id: str, rows: list[InferenceAttempt]) -> bool:
            result = original_post(tenant_id, rows)
            emitter.record(attempt(request_id="third"))
            return result

        emitter._post = post_then_fill  # type: ignore[method-assign]  # noqa: SLF001
        emitter.flush()
        emitter._post = original_post  # type: ignore[method-assign]  # noqa: SLF001
        emitter.flush()

        assert [row["requestId"] for row in gateway.rows(1)] == ["second", "third"]
        assert dropped_attempts() == {"overflow": 1}


class TestNeverHurtsTheCaller:
    @pytest.mark.parametrize(
        "overrides",
        [
            {"error_class": "the patient said no"},
            {"endpoint_host": "https://llm.example/v1"},
            {"endpoint_host": "llm.example:8443"},
            {"model": "gpt 5"},
            {"status": "done"},
            {"candidate_kind": "whatever"},
            {"deployment": "ON_PREM"},
            {"locality": "mars"},
            {"funding_tier": "free"},
            {"cpu_source": "guessed"},
            {"total_ms": -1},
            {"total_ms": 2_147_483_648},
            {"input_tokens": 1.5},
            {"http_status": 42},
            {"cpu_seconds": -0.1, "cpu_source": "measured"},
            {"cpu_seconds": float("nan"), "cpu_source": "measured"},
            {"trace_id": "not-hex"},
            {"span_id": "ABC"},
            {"tenant_id": ""},
            {"tenant_id": "tenantless:queue"},
            {"request_id": ""},
            {"started_at": datetime(2026, 11, 4, 10, 0)},  # noqa: DTZ001
            {"started_at": "2026-11-04"},
            {"tier": True},
        ],
    )
    def test_a_row_the_gateway_would_refuse_is_dropped_here(
        self, overrides: dict[str, object]
    ) -> None:
        # One bad row would otherwise lose the whole batch to a 400.
        gateway = Recorder()
        emitter = make(gateway)

        emitter.record(attempt(**overrides))
        emitter.record(attempt())
        emitter.flush()

        assert len(gateway.rows()) == 1
        assert dropped_attempts() == {"invalid": 1}

    @pytest.mark.parametrize(
        ("figure", "source"),
        [
            ("cpu_seconds", "cpu_source"),
            ("gpu_seconds", "gpu_source"),
            ("memory_mb", "memory_source"),
        ],
    )
    def test_a_figure_needs_a_source_label(self, figure: str, source: str) -> None:
        gateway = Recorder()
        emitter = make(gateway)

        emitter.record(attempt(**{figure: 1.5}))
        emitter.record(attempt(**{figure: 1.5, source: "measured"}))
        emitter.flush()

        assert len(gateway.rows()) == 1
        assert dropped_attempts() == {"invalid": 1}

    def test_record_attempt_does_not_raise_on_garbage(self) -> None:
        configure_attempt_emitter(
            gateway_url="http://gateway.test",
            service="text",
            service_token="tok",  # noqa: S106
            transport=httpx.MockTransport(Recorder()),
            autostart=False,
        )
        record_attempt("not an attempt")  # type: ignore[arg-type]
        assert dropped_attempts() == {"invalid": 1}

    def test_record_attempt_before_configuration_counts_and_returns(self) -> None:
        record_attempt(attempt())
        assert dropped_attempts() == {"unconfigured": 1}

    def test_record_does_not_wait_for_the_gateway(self) -> None:
        release = threading.Event()
        posted = threading.Event()

        def handler(_request: httpx.Request) -> httpx.Response:
            posted.set()
            assert release.wait(5)
            return httpx.Response(200, json={})

        emitter = AttemptEmitter(
            gateway_url="http://gateway.test",
            service="text",
            service_token="tok",  # noqa: S106
            transport=httpx.MockTransport(handler),
            batch_size=1,
            flush_interval_s=0.01,
        )
        try:
            emitter.record(attempt())
            assert posted.wait(5)
            # The gateway is stuck on the first row, and this still returns at once.
            emitter.record(attempt())
        finally:
            release.set()
            emitter.shutdown(timeout_s=5)

    def test_shutdown_delivers_what_is_buffered(self) -> None:
        gateway = Recorder()
        configure_attempt_emitter(
            gateway_url="http://gateway.test",
            service="text",
            service_token="tok",  # noqa: S106
            transport=httpx.MockTransport(gateway),
            flush_interval_s=60,
        )
        record_attempt(attempt())
        shutdown_attempt_emitter(timeout_s=5)

        assert len(gateway.rows()) == 1


def test_counts_drops_in_the_metric() -> None:
    prometheus = pytest.importorskip("prometheus_client")

    def sample() -> float:
        value = prometheus.REGISTRY.get_sample_value(
            "hope_inference_attempts_dropped_total", {"reason": "unconfigured"}
        )
        return value or 0.0

    before = sample()
    record_attempt(attempt())
    assert sample() == before + 1


class TestUsageEstimatedLabel:
    def test_the_label_travels_as_usage_estimated_only_when_true(self) -> None:
        from hope_obs.inference_attempt import _to_wire

        base = {
            "tenant_id": "t1",
            "request_id": "r1",
            "tier": 1,
            "candidate_kind": "primary",
            "attempt": 0,
            "service": "text",
            "operation": "generate",
            "provider": "p",
            "started_at": datetime(2026, 1, 1, tzinfo=UTC),
            "status": "ok",
        }
        assert "usageEstimated" not in _to_wire(InferenceAttempt(**base))
        assert _to_wire(InferenceAttempt(**base, usage_estimated=True))["usageEstimated"] is True

    def test_a_non_boolean_label_is_invalid(self) -> None:
        from hope_obs.inference_attempt import _is_valid

        row = InferenceAttempt(
            tenant_id="t1",
            request_id="r1",
            tier=1,
            candidate_kind="primary",
            attempt=0,
            service="text",
            operation="generate",
            provider="p",
            started_at=datetime(2026, 1, 1, tzinfo=UTC),
            status="ok",
            usage_estimated="yes",  # type: ignore[arg-type]
        )
        assert not _is_valid(row)


class TestAgentSlug:
    """TASK-1166 L3: the agent the attempt ran for, as its slug. A token, never free text."""

    def test_the_slug_travels_as_agent_slug(self) -> None:
        gateway = Recorder()
        emitter = make(gateway)

        emitter.record(attempt(agent_slug="clinic-summarizer"))
        emitter.record(attempt())
        emitter.flush()

        rows = gateway.rows()
        assert rows[0]["agentSlug"] == "clinic-summarizer"
        assert "agentSlug" not in rows[1]

    @pytest.mark.parametrize(
        "slug",
        ["", "two words", "-leading-dash", "a" * 129, "note: patient has", "x\ny"],
    )
    def test_a_slug_that_is_not_a_token_is_invalid(self, slug: str) -> None:
        emitter = make(Recorder())

        emitter.record(attempt(agent_slug=slug))

        assert dropped_attempts() == {"invalid": 1}


class TestAgentSlugToken:
    """An emitter passes a slug through this, so an odd slug costs the column, not the row."""

    @pytest.mark.parametrize(
        ("value", "expected"),
        [
            ("clinic-summarizer", "clinic-summarizer"),
            ("Legacy_Agent.v2", "Legacy_Agent.v2"),
            (None, None),
            ("", None),
            ("  ", None),
            ("two words", None),
            ("-x", None),
            ("a" * 129, None),
            (42, None),
        ],
    )
    def test_keeps_a_slug_token_only(self, value: object, expected: str | None) -> None:
        assert inference_attempt.agent_slug_token(value) == expected

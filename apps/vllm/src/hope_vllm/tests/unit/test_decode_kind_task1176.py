"""TASK-1176 lane B: the ``X-Hope-Decode-Kind`` header and its three metric series.

``partial`` and ``batch`` (case-insensitive, whitespace ignored) are those decode kinds; absent,
empty or any other value is ``final``. The kind is only recorded in metrics: ``decode`` is exactly
``partial``, ``final`` or ``batch`` (never the raw header), and no existing series changes.
"""

from __future__ import annotations

from typing import Any

import pytest
from httpx import AsyncClient

from hope_vllm.core import metrics
from hope_vllm.tests.conftest import HEADERS, SLUG, transcription_form, wav_bytes

ROUTE = "/v1/audio/transcriptions"
KIND_HEADER = "X-Hope-Decode-Kind"
CLIP_SECONDS = 7.0


async def post(client: AsyncClient, kind: str | None = None, **form: Any) -> Any:
    data, files = transcription_form(**form)
    headers = dict(HEADERS)
    if kind is not None:
        headers[KIND_HEADER] = kind
    return await client.post(ROUTE, data=data, files=files, headers=headers)


def decode_requests(decode: str, status: str, model: str = SLUG) -> float:
    return metrics.DECODE_REQUESTS_TOTAL.labels(  # noqa: SLF001
        model=model, decode=decode, status=status
    )._value.get()


def decode_seconds_count(decode: str, model: str = SLUG) -> float:
    child = metrics.DECODE_REQUEST_SECONDS.labels(model=model, decode=decode)
    return sum(b.get() for b in child._buckets)  # noqa: SLF001


def audio_seconds(decode: str, model: str = SLUG) -> float:
    return metrics.AUDIO_SECONDS_TOTAL.labels(
        model=model, decode=decode
    )._value.get()  # noqa: SLF001


def snapshot(decode: str) -> tuple[float, float, float]:
    return decode_requests(decode, "200"), decode_seconds_count(decode), audio_seconds(decode)


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("partial", "partial"),
        (None, "final"),
        ("final", "final"),
        ("PARTIAL ", "partial"),
        ("  Partial", "partial"),
        ("batch", "batch"),
        (" BATCH ", "batch"),
        ("banana", "final"),
        ("", "final"),
    ],
)
async def test_the_header_selects_the_decode_label(client, header, expected) -> None:  # type: ignore[no-untyped-def]
    before = snapshot(expected)
    response = await post(client, header)
    assert response.status_code == 200
    after = snapshot(expected)
    assert after[0] == before[0] + 1
    assert after[1] == before[1] + 1
    assert after[2] == pytest.approx(before[2] + CLIP_SECONDS, abs=0.05)


async def test_the_other_kind_is_untouched(client) -> None:  # type: ignore[no-untyped-def]
    before = snapshot("final")
    await post(client, "partial")
    assert snapshot("final") == before


async def test_a_refused_request_is_counted_with_its_real_status_and_no_audio(client) -> None:  # type: ignore[no-untyped-def]
    before_req = decode_requests("partial", "400")
    before_audio = audio_seconds("partial")
    response = await post(client, "partial", audio=wav_bytes(31.0))
    assert response.status_code == 400
    assert decode_requests("partial", "400") == before_req + 1
    assert audio_seconds("partial") == before_audio


async def test_a_refusal_before_the_model_is_known_uses_the_unresolved_label(client, resolver) -> None:  # type: ignore[no-untyped-def]
    resolver.missing.add("nope")
    before = decode_requests("final", "404", model="unresolved")
    assert (await post(client, None, model="nope")).status_code == 404
    assert decode_requests("final", "404", model="unresolved") == before + 1


async def test_the_existing_series_keep_their_shape_and_still_count(client) -> None:  # type: ignore[no-untyped-def]
    assert metrics.REQUESTS_TOTAL._labelnames == (
        "route",
        "kind",
        "model",
        "status",
    )  # noqa: SLF001
    assert metrics.REQUEST_SECONDS._labelnames == ("route", "kind")  # noqa: SLF001
    req = metrics.REQUESTS_TOTAL.labels(route=ROUTE, kind="asr", model=SLUG, status="200")
    secs = metrics.REQUEST_SECONDS.labels(route=ROUTE, kind="asr")
    before = (req._value.get(), sum(b.get() for b in secs._buckets))  # noqa: SLF001
    await post(client, "partial")
    assert req._value.get() == before[0] + 1  # noqa: SLF001
    assert sum(b.get() for b in secs._buckets) == before[1] + 1  # noqa: SLF001


async def test_the_response_is_identical_with_and_without_the_header(client) -> None:  # type: ignore[no-untyped-def]
    plain = await post(client, None)
    partial = await post(client, "partial")
    batch = await post(client, "batch")
    assert (plain.status_code, plain.content) == (partial.status_code, partial.content)
    assert (plain.status_code, plain.content) == (batch.status_code, batch.content)
    plain_v = await post(client, None, response_format="verbose_json")
    partial_v = await post(client, "partial", response_format="verbose_json")
    assert plain_v.status_code == partial_v.status_code == 200
    assert plain_v.json()["text"] == partial_v.json()["text"]
    assert plain_v.json()["duration"] == partial_v.json()["duration"]


def test_decode_latency_has_its_own_buckets_at_the_two_bars() -> None:
    """The final-text bar (1.0 s) and the refresh bar (1.5 s) are bucket boundaries, with one on
    each side, so a rule reads them without interpolating. The shared histograms keep theirs."""
    decode = metrics.DECODE_REQUEST_SECONDS._upper_bounds  # noqa: SLF001
    assert decode[:-1] == [
        0.05, 0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 5.0, 7.5, 10.0, 15.0, 30.0, 60.0,
    ]  # fmt: skip
    shared = metrics.REQUEST_SECONDS._upper_bounds  # noqa: SLF001
    assert shared[:-1] == [0.05, 0.1, 0.25, 0.5, 1.0, 2.0, 3.0, 5.0, 7.5, 10.0, 15.0, 30.0, 60.0]

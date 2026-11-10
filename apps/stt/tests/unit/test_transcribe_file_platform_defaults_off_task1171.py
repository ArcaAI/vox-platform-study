"""TASK-1171 AC-6 … AC-11 — batch platform-defaults-off run-out."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import dramatiq
import pytest

from stt.core.exceptions import (
    NON_RETRYABLE_EXCEPTIONS,
    AudioFormatError,
    CloudASRAuthError,
    CloudASRJobError,
    CloudASRTranscriptionError,
    PlatformDefaultsOffFinalJobError,
    PlatformDefaultsOffJobError,
)
from stt.core.messaging.broker import should_retry
from stt.pipeline.language_modes import LanguageModeUnsupportedError
from stt.streaming.engine_switch import PLATFORM_DEFAULTS_OFF_CODE, PLATFORM_DEFAULTS_OFF_MESSAGE
from stt.transcription.workers.transcribe_file import _transcribe_file_async
from tests.helpers.resolved_spec import FALLBACK_KEY, resolved_spec
from tests.unit.test_transcribe_file_fallback_task567 import (
    _harness,
    _make_result,
    _spec_with_two_fallbacks,
)


async def _run(batch, spec, *, flagged=True, **kw):
    p1, p2, p3, p4, p5, p6, api = _harness(batch=batch)
    with p1, p2, p3, p4, p5, p6:
        publisher = p6.kwargs["return_value"]
        try:
            await _transcribe_file_async(
                job_id="j-1",
                tenant_id="t-1",
                audio_uri="s3://a.wav",
                resolved_spec=spec,
                platform_defaults_off=flagged,
                **kw,
            )
            exc = None
        except BaseException as e:  # noqa: BLE001
            exc = e
    return exc, api, publisher


def _assert_reported_once(api, publisher):
    publisher.publish_error.assert_awaited_once_with(
        "j-1", PLATFORM_DEFAULTS_OFF_CODE, PLATFORM_DEFAULTS_OFF_MESSAGE
    )
    api.fail_job.assert_awaited_once()
    assert api.fail_job.await_args.kwargs["error_code"] == PLATFORM_DEFAULTS_OFF_CODE
    api.complete_job.assert_not_awaited()


@pytest.mark.asyncio
async def test_ac6_no_fallback_flagged_fails_platform_defaults_off():
    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=CloudASRTranscriptionError("5xx"))
    exc, api, pub = await _run(batch, resolved_spec(fallback=None))
    assert isinstance(exc, PlatformDefaultsOffJobError)
    assert exc.error_code == PLATFORM_DEFAULTS_OFF_CODE
    assert exc.message == PLATFORM_DEFAULTS_OFF_MESSAGE
    assert batch.transcribe.await_count == 1
    _assert_reported_once(api, pub)


@pytest.mark.asyncio
async def test_ac7_whole_chain_fails_flagged():
    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=CloudASRTranscriptionError("x"))
    exc, api, pub = await _run(batch, _spec_with_two_fallbacks())
    assert isinstance(exc, PlatformDefaultsOffJobError)
    assert batch.transcribe.await_count == 3
    _assert_reported_once(api, pub)


@pytest.mark.asyncio
async def test_ac7_language_skip_runs_out_flagged():
    import importlib

    tf = importlib.import_module("stt.transcription.workers.transcribe_file")

    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=CloudASRTranscriptionError("x"))
    orig = tf._resolve_chain_language
    spec = resolved_spec()

    def _maybe(bundle, key, *a, **k):
        if key == FALLBACK_KEY:
            raise LanguageModeUnsupportedError("ml", MagicMock())
        return orig(bundle, key, *a, **k)

    with patch.object(tf, "_resolve_chain_language", side_effect=_maybe):
        exc, api, pub = await _run(batch, spec)
    assert isinstance(exc, PlatformDefaultsOffJobError)
    assert batch.transcribe.await_count == 1
    _assert_reported_once(api, pub)


@pytest.mark.asyncio
async def test_ac8_budget_stays_budget():
    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=CloudASRTranscriptionError("x"))
    with patch(
        "stt.transcription.workers.transcribe_file._chain_budget_spent", return_value=True
    ):
        exc, api, pub = await _run(batch, _spec_with_two_fallbacks())
    assert isinstance(exc, CloudASRJobError)
    assert not isinstance(exc, PlatformDefaultsOffJobError)
    assert all(c.args[1] != PLATFORM_DEFAULTS_OFF_CODE for c in pub.publish_error.await_args_list)


@pytest.mark.asyncio
async def test_ac9_auth_error_last_is_final_class_and_not_retried():
    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=CloudASRAuthError("401"))
    exc, api, pub = await _run(batch, resolved_spec(fallback=None))
    assert isinstance(exc, PlatformDefaultsOffFinalJobError)
    assert isinstance(exc, NON_RETRYABLE_EXCEPTIONS)
    assert should_retry(0, exc) is False
    _assert_reported_once(api, pub)


@pytest.mark.asyncio
async def test_ac9_retryable_last_is_retryable_class():
    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=CloudASRTranscriptionError("5xx"))
    exc, _, _ = await _run(batch, resolved_spec(fallback=None))
    assert type(exc) is PlatformDefaultsOffJobError
    assert should_retry(0, exc) is True


@pytest.mark.asyncio
async def test_ac10_unflagged_unchanged():
    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=CloudASRTranscriptionError("5xx"))
    exc, api, pub = await _run(batch, resolved_spec(fallback=None), flagged=False)
    assert type(exc) is CloudASRTranscriptionError
    assert api.fail_job.await_args.kwargs["error_code"] == "INTERNAL_ERROR"

    batch.transcribe = AsyncMock(side_effect=CloudASRTranscriptionError("5xx"))
    exc, api, pub = await _run(batch, _spec_with_two_fallbacks(), flagged=False)
    assert type(exc) is CloudASRTranscriptionError


@pytest.mark.asyncio
async def test_ac11_audio_error_stays_audio_when_flagged():
    batch = AsyncMock()
    batch.transcribe = AsyncMock(side_effect=AudioFormatError("bad"))
    exc, api, pub = await _run(batch, resolved_spec())
    assert isinstance(exc, AudioFormatError)
    assert api.fail_job.await_args.kwargs["error_code"] == AudioFormatError.error_code


@pytest.mark.asyncio
async def test_ac11_resolved_spec_required_stays():
    batch = AsyncMock()
    exc, api, pub = await _run(batch, None)
    assert isinstance(exc, dramatiq.middleware.SkipMessage)
    assert api.fail_job.await_args.kwargs["error_code"] == "RESOLVED_SPEC_REQUIRED"

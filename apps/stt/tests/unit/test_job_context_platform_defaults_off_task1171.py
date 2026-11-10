"""TASK-1171 AC-5 — the batch flag rides as a Dramatiq message option."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from stt.transcription.workers import job_context as jc
from tests.helpers.resolved_spec import resolved_spec


def _with_options(options):
    message = SimpleNamespace(options=options)
    return patch.object(jc, "_current_message", return_value=message)


def test_option_key_is_platform_defaults_off():
    assert jc.PLATFORM_DEFAULTS_OFF_OPTION == "platform_defaults_off"


def test_true_option_reads_true():
    with _with_options({"platform_defaults_off": True}):
        assert jc.current_platform_defaults_off() is True


@pytest.mark.parametrize("options", [{}, {"platform_defaults_off": "true"}, {"platform_defaults_off": 1}, {"platform_defaults_off": False}])
def test_absent_or_non_bool_reads_false(options):
    with _with_options(options):
        assert jc.current_platform_defaults_off() is False


def test_no_message_reads_false():
    with patch.object(jc, "_current_message", return_value=None):
        assert jc.current_platform_defaults_off() is False


@pytest.mark.parametrize("flag", [True, False])
def test_actor_forwards_flag(flag):
    from stt.transcription.workers.transcribe_file import transcribe_file

    with (
        patch(
            "stt.transcription.workers.transcribe_file._transcribe_file_async",
            new_callable=MagicMock,
        ) as inner,
        patch("stt.transcription.workers.transcribe_file.run_on_worker_loop"),
        patch("stt.transcription.workers.transcribe_file.refresh_job_concurrency_limit"),
        patch(
            "stt.transcription.workers.transcribe_file.current_platform_defaults_off",
            return_value=flag,
        ),
    ):
        transcribe_file.fn(
            "job-1", "t-1", None, "s3://a.wav", resolved_spec=resolved_spec()
        )
    assert inner.call_args.kwargs["platform_defaults_off"] is flag

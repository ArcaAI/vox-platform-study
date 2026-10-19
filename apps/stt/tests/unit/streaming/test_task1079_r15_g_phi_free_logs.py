"""TASK-1079 r15-G — transcript text never reaches a log line."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
import structlog
from structlog.testing import capture_logs

from stt.streaming.log_safe import text_log_fields
from stt.streaming.schemas import SegmentResult

SECRET = "patient Kamala Joseph MRN 55821 has sugar"


@pytest.mark.unit
def test_text_log_fields_carry_no_text() -> None:
    fields = text_log_fields("final", SECRET)
    assert fields["final_chars"] == len(SECRET)
    assert fields["final_tokens"] == len(SECRET.split())
    assert len(fields["final_sha8"]) == 8
    assert fields["final_latin_ratio"] == 1.0
    assert "Kamala" not in repr(fields)


@pytest.mark.unit
def test_non_latin_ratio_and_empty() -> None:
    assert text_log_fields("x", "കമല abc")["x_latin_ratio"] == 0.5
    empty = text_log_fields("x", "")
    assert empty["x_chars"] == 0 and empty["x_tokens"] == 0


@pytest.mark.unit
async def test_result_published_log_has_no_text() -> None:
    from stt.streaming import redis_streams

    saved = redis_streams.logger
    structlog.reset_defaults()
    redis_streams.logger = structlog.get_logger("x")
    try:
        redis = AsyncMock()
        redis.xadd.return_value = b"1-0"
        publisher = redis_streams.ResultPublisher(redis=redis, session_id="s1")
        with capture_logs() as logs:
            await publisher.publish(SegmentResult(text=SECRET, is_final=True))
    finally:
        redis_streams.logger = saved
    assert logs
    assert "Kamala" not in repr(logs) and "text_preview" not in repr(logs)

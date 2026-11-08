"""The ``transcription`` family (TASK-1164 AC-5) — any ASR checkpoint vLLM serves through its
own ``SupportsTranscription`` interface, with the MODEL CLASS building the prompt.

``whisper`` rows keep HOPE's own decoder (``vllm_backend.VllmWhisperEngine``): upstream's
Whisper prompt still writes ``<|prev|>`` and has the open early-EOS bug. Every other family
(Cohere-Transcribe, Qwen3-ASR, Voxtral, Granite Speech, Gemma3n …) has a model-specific
prompt that HOPE has no business re-deriving, so this adapter asks the class for it, exactly
as vLLM's own ``/v1/audio/transcriptions`` does (``entrypoints/speech_to_text/base/
serving.py``) minus the chunking: a window longer than the model's clip is refused by the
route, never split here.

Surface used, verified against the vLLM **0.33.0** sources (first verified on 0.30.0; the
``SupportsTranscription`` protocol and ``config/speech_to_text.py`` are unchanged between the
two apart from docstrings and a ``TokenizerLike`` annotation, TASK-1165):

* ``SupportsTranscription`` (``vllm/model_executor/models/interfaces.py:1338``) — the class
  attribute ``supports_transcription = True`` is what ``supports_transcription()`` (``:1525``)
  tests; ``get_speech_to_text_config(model_config, task_type)`` (``:1427``) returns the
  ``SpeechToTextConfig`` (``vllm/config/speech_to_text.py:55``: ``sample_rate``,
  ``max_audio_clip_s`` — ``None`` = unlimited); ``validate_language(language)`` (``:1403``)
  raises ``ValueError`` only for a NON-ISO code — a valid ISO 639-1 code the model does not
  speak merely WARNS and is decoded anyway (lane G saw ``ml`` decode on Cohere), so the
  adapter first checks the class's own ``supported_languages`` (``:1342``) when it declares
  any;
  ``get_generation_prompt(SpeechToTextParams)`` (``:1388``) returns a ``PromptType``
  ``AsyncLLM.generate`` accepts as is; ``post_process_output(text)`` (``:1447``) strips a
  model's own output tags.
* ``SpeechToTextParams`` (``vllm/config/speech_to_text.py:17``) — ``audio``, ``stt_config``,
  ``model_config``, ``language``, ``task_type``, ``request_prompt`` (0.33 also has
  ``hotwords`` / ``to_language``, both defaulted and unused here).
* ``get_model_cls(model_config)`` (``vllm/model_executor/model_loader/utils.py:359``) and
  ``AsyncEngineArgs.create_model_config()`` (``vllm/engine/arg_utils.py:1982``) — resolve the
  class from the checkpoint's ``config.json`` WITHOUT loading weights, so a refusal costs no GPU.
* ``SamplingParams(max_tokens=None)`` — vLLM v1 then fills ``max_model_len − prompt length``
  itself (``vllm/v1/engine/input_processor.py:477``), audio placeholder tokens included, which
  is the budget upstream's transcription route uses too. Never the default of 16. vLLM 0.32's
  #57035 (``max_tokens`` is an upper bound, not reserved from the context) changes only the
  entrypoint renderer, not this raw-prompt ``AsyncLLM.generate`` path.

Nothing here imports vLLM: the factory passes the classes in, so this module (and its tests)
import on a Mac.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from hope_vllm.audio import SAMPLE_RATE
from hope_vllm.engine.base import (
    DecodeRequest,
    DecodeResult,
    EngineBuildRefused,
    UnsupportedLanguageError,
)
from hope_vllm.spec import ResolvedServingSpec

#: The only task this service runs (translation is out of scope).
TRANSCRIBE = "transcribe"


def speech_to_text_config(spec: ResolvedServingSpec, model_cls: Any, model_config: Any) -> Any:
    """The model's ``SpeechToTextConfig``, or a NAMED refusal — before any weights load.

    * ``FAMILY_UNSUPPORTED`` — the checkpoint's class has no ``SupportsTranscription``, so
      there is no prompt to build (the row's ``family`` is wrong for these weights).
    * ``SAMPLE_RATE_UNSUPPORTED`` — the route resamples every window to 16 kHz; a model that
      wants another rate would be fed the wrong audio without a word.
    """
    if not getattr(model_cls, "supports_transcription", False):
        raise EngineBuildRefused(
            "FAMILY_UNSUPPORTED",
            f"model '{spec.slug}' is family 'transcription', but its vLLM class "
            f"{getattr(model_cls, '__name__', model_cls)!s} does not implement "
            "SupportsTranscription",
        )
    stt_config = model_cls.get_speech_to_text_config(model_config, TRANSCRIBE)
    if int(stt_config.sample_rate) != SAMPLE_RATE:
        raise EngineBuildRefused(
            "SAMPLE_RATE_UNSUPPORTED",
            f"model '{spec.slug}' expects {stt_config.sample_rate:g} Hz audio; this service "
            f"feeds every window at {SAMPLE_RATE} Hz",
        )
    return stt_config


def engine_queue_ms(output: Any) -> float | None:
    """vLLM's scheduler wait, when the engine attaches request stats (best effort)."""
    metrics = getattr(output, "metrics", None)
    queued = getattr(metrics, "queued_ts", None)
    scheduled = getattr(metrics, "scheduled_ts", None)
    if (
        isinstance(queued, int | float)
        and isinstance(scheduled, int | float)
        and scheduled >= queued
    ):
        return (scheduled - queued) * 1000.0
    return None


@dataclass(frozen=True)
class TranscriptionApi:
    """The two vLLM constructors a decode needs, captured at (lazy) import time."""

    stt_params: Callable[..., Any]
    sampling_params: Callable[..., Any]


class VllmTranscriptionEngine:
    """One resident ``AsyncLLM`` serving one ``SupportsTranscription`` checkpoint."""

    def __init__(
        self,
        *,
        api: TranscriptionApi,
        engine: Any,
        spec: ResolvedServingSpec,
        model_cls: Any,
        stt_config: Any,
    ) -> None:
        self._api = api
        self._engine = engine
        self._spec = spec
        self._model_cls = model_cls
        self._stt_config = stt_config
        clip = stt_config.max_audio_clip_s
        self.max_audio_seconds: float | None = None if clip is None else float(clip)
        self._shutdown_task: asyncio.Future[None] | None = None

    async def transcribe(self, request: DecodeRequest) -> DecodeResult:
        cls = self._model_cls
        supported = getattr(cls, "supported_languages", None) or {}
        if request.language is not None and supported and request.language not in supported:
            raise UnsupportedLanguageError(
                f"model '{self._spec.slug}' cannot transcribe language '{request.language}'; "
                f"it supports {sorted(supported)}"
            )
        try:
            language = cls.validate_language(request.language)
        except ValueError as exc:
            raise UnsupportedLanguageError(
                f"model '{self._spec.slug}' cannot transcribe language "
                f"'{request.language}': {exc}"
            ) from None
        prompt = cls.get_generation_prompt(
            self._api.stt_params(
                audio=request.audio,
                stt_config=self._stt_config,
                model_config=self._engine.model_config,
                language=language,
                task_type=TRANSCRIBE,
                request_prompt=request.prompt or "",
            )
        )
        params = self._api.sampling_params(
            temperature=request.temperature,
            max_tokens=request.max_tokens,
            skip_special_tokens=True,
        )
        started = time.perf_counter()
        final: Any = None
        try:
            async for output in self._engine.generate(prompt, params, request.request_id):
                final = output
        except asyncio.CancelledError:
            # The caller went away: free the batch slot instead of decoding for nobody.
            await self._engine.abort(request.request_id)
            raise
        decode_ms = (time.perf_counter() - started) * 1000.0
        if final is None or not final.outputs:
            return DecodeResult(
                text="", finish_reason=None, decode_ms=decode_ms, engine_queue_ms=None
            )
        completion = final.outputs[0]
        return DecodeResult(
            text=cls.post_process_output(completion.text).strip(),
            finish_reason=completion.finish_reason,
            decode_ms=decode_ms,
            engine_queue_ms=engine_queue_ms(final),
        )

    async def shutdown(self) -> None:
        """Idempotent: every caller awaits the ONE shutdown."""
        if self._shutdown_task is None:
            self._shutdown_task = asyncio.ensure_future(asyncio.to_thread(self._engine.shutdown))
        await asyncio.shield(self._shutdown_task)

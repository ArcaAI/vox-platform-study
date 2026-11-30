"""Batch transcription service.

Orchestrates the full transcription pipeline:
    Preprocessing → VAD → ASR Inference → Diarization → Postprocessing

ASR engines supported:
- Whisper family (ONNX via HuggingFace)
- NeMo Parakeet family (HuggingFace)
- Azure Speech Service (per-pipeline API key)
"""

import asyncio
import functools
import inspect
import io
import json
import logging
import os
import tempfile
import threading
import time
import wave
from collections.abc import Awaitable, Callable
from typing import Any, cast

import numpy as np
from azure.cognitiveservices.speech import (
    CancellationReason,
    ResultReason,
    SpeechConfig,
    audio,
    transcription,
)
from hope_env import real_secret
from hope_obs import redact_id

from ..core import tenant_egress
from ..core.config.settings import get_settings
from ..core.exceptions import (
    NON_RETRYABLE_EXCEPTIONS,
    CloudASRAuthError,
    CloudASRQuotaError,
    CloudASRTranscriptionError,
    TranscriptionError,
)
from ..core.initial_prompt import compose_prompt
from ..core.metering import BYTE_SOURCE_APP, BYTE_SOURCE_WIRE, DEVICE_CUDA, normalize_device
from ..core.metrics import (
    record_transcription,
    record_transcription_error,
    track_model_inference,
)
from ..models.azure_speech_loader import normalize_language_for_azure
from ..models.base_loader import LoadedModel
from ..models.cache import get_model_cache
from ..models.cloud_asr import resolve_override_key, with_inference_retry
from ..models.served_engine import is_library_selected, served_engine_format
from ..models.whisper_kwargs import build_whisper_generate_kwargs
from ..pipeline.dto import (
    AiModelConfig,
    AiModelFormat,
    InferenceConfig,
    ModelTaskType,
    PipelineConfig,
)
from .dto import (
    AudioSegment,
    ChunkTranscriptionResult,
    RawTranscription,
    SentenceTimestamp,
    TimingMetrics,
    TranscriptionResult,
    WordTimestamp,
)
from .preprocessing import get_preprocessor

logger = logging.getLogger(__name__)


def _embedding_slug(pipeline_config: PipelineConfig | None) -> str | None:
    """The registry SLUG of the job's speaker-embedding model, or ``None``.

    TASK-887 — the slug is the identity a ``UserVoiceProfile.modelId`` is compared against,
    so it decides which enrolled profiles belong to this job's vector space.
    """
    ref = getattr(getattr(pipeline_config, "spec", None), "models", None)
    embedding = getattr(ref, "embedding", None) if ref is not None else None
    slug = getattr(embedding, "slug", None) if embedding is not None else None
    return str(slug) if slug else None


def _embedding_model_id(
    pipeline_config: PipelineConfig | None,
    model_configs: dict[str, AiModelConfig] | None,
) -> str | None:
    """The LOADER id of the job's speaker-embedding model: INLINE hf id, else the slug's row.

    TASK-880 closed this gap for streaming and left the batch path reading INLINE refs only,
    while `pipeline_spec_from_resolved` emits a SLUG ref for every agent — so every agent job
    silently fell through to the platform singleton. TASK-887 deleted that singleton, so the
    slug branch is now the only way an agent job diarizes at all. The bundle already carries
    the resolved row, so this adds no database read.
    """
    ref = getattr(getattr(pipeline_config, "spec", None), "models", None)
    embedding = getattr(ref, "embedding", None) if ref is not None else None
    if embedding is None:
        return None
    if getattr(embedding, "is_inline", False) and embedding.inline:
        return str(embedding.inline.hf_model_id)
    slug = getattr(embedding, "slug", None)
    row = (model_configs or {}).get(slug) if slug else None
    source_uri = getattr(row, "source_uri", None) if row is not None else None
    return str(source_uri) if source_uri else None


def _resolve_chunking(config: Any) -> tuple[float, int, int]:
    """``(chunk_length_s, stride_left, stride_right)`` for a batch inference run.

    TASK-880 — the ONE source is the resolved spec: `stt.transcription.chunkLengthS`
    and `stt.transcription.strideLengthS` are deleted, so an agent that expresses no
    opinion gets `InferenceConfig`'s own defaults (15 s and `[4, 2]` — the same numbers
    those keys carried, declared where every other engine default lives) rather than a
    per-process setting. Both call sites read through here, which is also what closes
    the older half of the split: `_transcribe_optimum_onnx` never consulted the spec at
    all, so an agent's chunking applied on one batch path and not the other.

    Defensive about shape because `config` is `Any` at both call sites and unit tests
    pass `MagicMock`s: a non-numeric value falls back to the dataclass default rather
    than reaching `float()`.
    """
    default = InferenceConfig()
    raw_chunk = getattr(config, "chunk_length_sec", None)
    chunk_length_s = (
        float(raw_chunk)
        if isinstance(raw_chunk, (int, float)) and not isinstance(raw_chunk, bool)
        else float(default.chunk_length_sec)
    )
    raw_stride = getattr(config, "stride_length_sec", None)
    if isinstance(raw_stride, (tuple, list)) and len(raw_stride) == 2:
        try:
            return chunk_length_s, int(raw_stride[0]), int(raw_stride[1])
        except (TypeError, ValueError):
            pass
    return chunk_length_s, int(default.stride_length_sec[0]), int(default.stride_length_sec[1])


def _model_seconds(config: Any, field: str, default: float) -> float:
    """BUG-058 OD-3 — a model-declared cadence value, or ``default`` when absent / not numeric.

    Clamped to ``ASR_PROFILE_BATCH_RANGES`` (the TS DTO bounds): the spec parse already
    refuses an out-of-range value, but a config built any other way must not reach the
    poll loop with a 0.
    """
    from ..pipeline.spec import ASR_PROFILE_BATCH_RANGES

    value = getattr(config, field, None)
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return default
    low, high = ASR_PROFILE_BATCH_RANGES[field]
    return min(max(float(value), low), high)


def _sarvam_needs_whole_file(model: Any, config: Any) -> bool:
    """BUG-058 — should a Sarvam job skip per-VAD-segment calls and send the whole file?

    Per-segment calls stay on Sarvam's synchronous REST endpoint only when every piece
    fits the ASR row's ``maxDecodeWindowSec`` (pieces are at most ``chunk_length_s``).
    Otherwise each segment would become its own async batch job, so the file goes through
    ONE job instead (``_run_sarvam_inference`` picks async for it). Non-Sarvam: ``False``.
    """
    if getattr(model, "format", None) != AiModelFormat.SARVAM:
        return False
    window = getattr(config, "max_decode_window_sec", None)
    if not isinstance(window, (int, float)) or isinstance(window, bool) or window <= 0:
        return True
    chunk_length_s, _, _ = _resolve_chunking(config)
    return chunk_length_s > window


def _segment_bounds(seg: dict[str, Any]) -> tuple[float, float]:
    """``(start, end)`` seconds of a segment dict, in either spelling this file uses.

    ``per_segment_results`` entries carry ``start_time``/``end_time``; the segments an
    ASR engine returns carry ``start``/``end``. Both flow through the same speaker
    projection, so reading the times has to accept both — assuming one spelling is
    how the projection came to be a no-op on the engine segments.

    A missing or non-numeric value reads as ``0.0``: the caller's ``end <= start``
    guard then skips the segment, which is the honest outcome for a span that cannot
    be located in time.
    """

    def _num(keys: tuple[str, str], default: float) -> float:
        for key in keys:
            value = seg.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return float(value)
        return default

    start = _num(("start_time", "start"), 0.0)
    return start, _num(("end_time", "end"), start)


def _clamp_segment_times(segments: list[dict[str, Any]], duration_s: float) -> None:
    """Clip engine-reported segment times to the audio that produced them, in place.

    Whisper-family engines PAD their input up to a fixed context window (30 s) and
    then report the padded window's end as the segment's ``t1``. Batch shipped that
    verbatim, so an 11.7 s clip came back as ``t1Ms = t0Ms + 30000`` on every row
    — the second segment claiming to end at 35 s, past the end of the recording.

    A timestamp beyond the buffer the engine was HANDED is padding, never speech,
    whichever engine produced it, so the bound is applied once here rather than in
    each adapter. Segments already inside the audio are left exactly as the engine
    timed them: this clamps fabricated ends, it does not synthesise real ones.
    """
    if duration_s <= 0:
        return
    for seg in segments:
        if not isinstance(seg, dict):
            continue
        # isinstance gates (not float()) so a None/absent/bogus value is left
        # untouched rather than coerced into a fabricated timestamp of its own.
        raw_start = seg.get("start")
        start = 0.0
        if isinstance(raw_start, (int, float)) and not isinstance(raw_start, bool):
            start = min(max(float(raw_start), 0.0), duration_s)
            seg["start"] = start
        raw_end = seg.get("end")
        if isinstance(raw_end, (int, float)) and not isinstance(raw_end, bool):
            seg["end"] = min(max(float(raw_end), start), duration_s)


# Cloud ASR engines whose loaders accept a per-tenant ``provider_overrides``
# dict (BYOK). For these the batch ASR load bypasses the shared by-slug
# cache when an override is present. Mirrors the streaming set in session_manager.
_CLOUD_ASR_OVERRIDE_FORMATS = frozenset(
    {
        AiModelFormat.AZURE_SPEECH,
        AiModelFormat.AZURE_FOUNDRY,
        AiModelFormat.SARVAM,
        AiModelFormat.OPENAI,
        # TASK-1150 — a tenant's own OpenAI-compatible server. Its bearer key is the
        # tenant's, so it meters like every tenant row: BYOK against its connection.
        AiModelFormat.OPENAI_COMPATIBLE,
    }
)

# The one AiModelFormat whose lowercased value does NOT match
# its seeded AiProviderConnection id (see KNOWN_PROVIDERS in
# packages/applications/src/services/usageLedger/vocabulary.ts): AZURE_SPEECH
# lowercases to "azure_speech" but the connection id is "azure-speech"
# (hyphenated). Every other cloud format's lowercased value already matches
# (SARVAM -> "sarvam", OPENAI -> "openai"), so only this one needs a mapping —
# guessing the rest would risk silently forking a rollup dimension instead.
_ENGINE_ID_OVERRIDES: dict[AiModelFormat, str] = {
    AiModelFormat.AZURE_SPEECH: "azure-speech",
    # TASK-880 — AZURE_FOUNDRY lowercases to "azure_foundry" while its connection id
    # is "azure-foundry" (it has its own row now, no longer aliasing azure-speech).
    AiModelFormat.AZURE_FOUNDRY: "azure-foundry",
}

# Which ``provider_overrides`` KEY each cloud ASR format reads its credential from.
# Kept in lockstep with the loaders by
# ``tests/unit/test_batch_service_usage_attribution.py``, which imports the loaders'
# own constants and asserts agreement.
#
# TASK-880 — AZURE_FOUNDRY reads ``azure-foundry``, not ``azure-speech``. Aliasing made
# one credential the gate for two engines with different data-residency postures: a
# tenant could not enable Speech without also enabling a PREVIEW service for its PHI,
# and could not point Foundry at a different resource. Attribution follows the key the
# LOADER actually reads, so this must move with it or a Foundry call served on the
# tenant's own Foundry key would meter as platform CLOUD.
_OVERRIDE_KEY_BY_FORMAT: dict[AiModelFormat, str] = {
    AiModelFormat.AZURE_SPEECH: "azure-speech",  # azure_speech_loader.py
    AiModelFormat.AZURE_FOUNDRY: "azure-foundry",  # azure_foundry_loader.py
    AiModelFormat.SARVAM: "sarvam",  # sarvam_loader.SARVAM_OVERRIDE_KEY
    AiModelFormat.OPENAI: "openai",  # openai_loader.OPENAI_OVERRIDE_KEY
    # openai_compatible_loader.OPENAI_COMPATIBLE_OVERRIDE_KEY
    AiModelFormat.OPENAI_COMPATIBLE: "openai-compatible",
}

# The ASR formats whose load bypasses the by-slug cache so ``provider_overrides``
# reach the loader: the cloud set above, plus TASK-1021's `vllm` — no vendor key, but
# its connection entry (WHERE to call, per tenant connection) arrives the same way.
# Kept apart from ``_CLOUD_ASR_OVERRIDE_FORMATS``, which also decides BYOK/CLOUD
# funding: `vllm` is platform hardware and meters SELF_HOSTED.
_UNCACHED_OVERRIDE_ASR_FORMATS = _CLOUD_ASR_OVERRIDE_FORMATS | {AiModelFormat.VLLM}


def resolve_usage_attribution(
    asr_format: AiModelFormat,
    provider_overrides: dict[str, Any] | None,
    *,
    connection_key: str | None = None,
    connection_id: str | None = None,
) -> tuple[str, str, str | None]:
    """Map the loaded ASR model's format to a ``(engine, deployment, connection_id)``.

    A format outside ``_CLOUD_ASR_OVERRIDE_FORMATS`` runs on the platform's own
    hardware and is ``"SELF_HOSTED"``. A cloud format is ``"BYOK"`` only when it
    was served on the TENANT's own credential; otherwise it is platform-funded
    ``"CLOUD"``.

    Two corrections over the previous rule, both of which misattributed
    real money:

    1. **Key-specific, not dict-truthy.** The old predicate was
       ``bool(provider_overrides)`` on the WHOLE map, so a tenant holding a
       Sarvam key had its Azure-Speech call marked BYOK — and vice versa. The
       entry is now looked up under the key the LOADER actually read.
    2. **Funding is declared, not inferred.** The gateway can inject a
       credential from the SYSTEM-tenant platform default as well as from the
       caller's own row; on the wire they are identical. ``entry["funding"]``
       says which, and a platform-funded call meters as ``"CLOUD"`` so its cost reaches the COGS rollups instead of being zeroed as
       ``BYOK_NOTIONAL``.

    An ABSENT ``funding`` means ``"tenant"``: a gateway that does not stamp it
    has no platform tier to draw from, so every credential it can inject is the
    caller's own. That makes the default exact for older senders rather than a
    guess, and an unrecognized value degrades the same conservative way.

    TASK-958 — the third element names WHICH ``AiProviderConnection`` was spent. A
    tenant may hold several connections for one vendor, so ``engine`` alone can no
    longer answer "which of my two keys paid for this". Two things follow:

    1. The entry is looked up under the chain's ``connection_key`` first (the tenant
       connection's ``slug``) and the loader's ``override_key`` second — the SAME
       two-step read `stt.models.cloud_asr.resolve_override_key` performs, because
       attribution must follow the key the LOADER actually read or a call served on
       account #2 would meter against account #1.
    2. The id itself comes from that entry when it carries one, and otherwise from the
       spec-declared ``connection_id`` — which is the only source a SELF_HOSTED engine
       has, since it holds a connection row but no credential entry. ``None`` means the
       sender stamped neither, and the ledger records no connection rather than
       guessing one from the provider name.
    """
    is_cloud = asr_format in _CLOUD_ASR_OVERRIDE_FORMATS
    engine = (
        _ENGINE_ID_OVERRIDES.get(asr_format)
        or str(getattr(asr_format, "value", asr_format)).lower()
    )
    if not is_cloud:
        return engine, "SELF_HOSTED", connection_id

    override_key = _OVERRIDE_KEY_BY_FORMAT.get(asr_format)
    entry = (
        resolve_override_key(provider_overrides, override_key, connection_key=connection_key)
        if override_key
        else None
    )
    if not isinstance(entry, dict) or not entry:
        return engine, "CLOUD", connection_id

    served_connection = entry.get("connection_id") or connection_id
    return (
        engine,
        ("CLOUD" if entry.get("funding") == "platform" else "BYOK"),
        str(served_connection) if served_connection else None,
    )


class BatchTranscriptionService:
    """Service for batch (file) transcription.

    Pipeline: Preprocess → VAD → ASR → Diarization → Postprocess
    """

    # ------------------------------------------------------------------
    # Chunk overlap de-duplication
    # ------------------------------------------------------------------

    @staticmethod
    def _dedup_overlap(
        previous_text: str,
        current_text: str,
        max_overlap_words: int = 12,
    ) -> str:
        """Remove overlapping words between consecutive chunk texts.

        When audio is split with a stride overlap, the ASR engine often
        transcribes the same words at the end of chunk *N* and the start
        of chunk *N+1*.  This method finds the longest matching suffix of
        *previous_text* that matches a prefix of *current_text* and
        returns *current_text* with that prefix stripped.

        Args:
            previous_text: Transcribed text from the previous chunk.
            current_text: Transcribed text from the current chunk.
            max_overlap_words: Maximum number of trailing/leading words to
                compare.  Capped to the stride duration worth of words
                (typically ~12 words for a 6-second stride).

        Returns:
            *current_text* with any duplicated leading words removed.
        """
        # Body extracted to stt.postprocessing.overlap so the
        # streaming force-emit boundary reuses the same semantics without
        # importing this (Azure-SDK-heavy) module.
        from stt.postprocessing.overlap import dedup_overlap

        return dedup_overlap(previous_text, current_text, max_overlap_words)

    @staticmethod
    def _split_vad_segments_for_embedding(
        segments: list[Any],
        max_window_s: float = 5.0,
    ) -> list[tuple[float, float]]:
        """Split long speech segments into embedding-sized windows.

        Non-speech segments are excluded. Segments shorter than
        *max_window_s* are returned as-is. Longer segments are split
        into consecutive windows of *max_window_s*.
        """
        result: list[tuple[float, float]] = []
        for seg in segments:
            if not getattr(seg, "is_speech", True):
                continue
            start = seg.start_time
            end = seg.end_time
            duration = end - start
            if duration <= max_window_s:
                result.append((start, end))
            else:
                cursor = start
                while cursor < end:
                    window_end = min(cursor + max_window_s, end)
                    result.append((cursor, window_end))
                    cursor = window_end
        return result

    async def transcribe(
        self,
        job_id: str,
        audio_bytes: bytes,
        pipeline_config: PipelineConfig,
        progress_callback: Callable[[int], None] | None = None,
        tenant_id: str | None = None,
        consultation_id: str | None = None,
        chunk_callback: Callable[[ChunkTranscriptionResult], Awaitable[None]] | None = None,
        blob_service: Any = None,
        audio_filename: str | None = None,
        user_id: str | None = None,
        provider_overrides: dict[str, Any] | None = None,
        model_configs: dict[str, AiModelConfig] | None = None,
        voice_profiles: list[dict[str, Any]] | None = None,
        decode_memo: Any | None = None,
    ) -> TranscriptionResult:
        """
        Transcribe audio file with optional speaker diarization.

        TASK-861: ``model_configs`` (slug → ``AiModelConfig``) is the pre-resolved
        registry the gateway put in ``resolved_spec``; it is the only source of a
        slug-referenced model's config (TASK-1006 removed the registry read).

        Steps:
        1. Load required models
        2. Preprocess audio (resample, normalize, denoise, VAD)
        3. Run ASR inference (per-segment when VAD active, full-audio otherwise)
        4. Run speaker diarization (if enabled)
        5. Postprocess (timestamps, punctuation)
        6. Return result with timing metrics

        Args:
            job_id: Job ID for tracking
            audio_bytes: Raw audio bytes
            pipeline_config: Pipeline configuration
            progress_callback: Optional callback for progress updates (0-100)
            tenant_id: Tenant for diarization scope (required if diarization enabled)
            consultation_id: Optional consultation context for diarization
            chunk_callback: Optional callback invoked after each sliding-window
                chunk is transcribed, enabling near-real-time partial results.
            user_id: Optional authenticated user ID. Kept on the worker→service contract;
                since TASK-887 diarization labels come from the gateway-resolved
                ``voice_profiles`` rather than from a user lookup performed here.
            voice_profiles: TASK-887 — the end-user's ENROLLED voice profiles, already
                filtered by the gateway to the agent's speaker-embedding model. Seeded on
                the speaker tracker so a matched segment carries the enrolled label;
                everything else stays ``Speaker N``.
            decode_memo: TASK-1184 — the Temporal activity's chunk-level decode checkpoints
                (``decode_memo.EngineDecodeMemo``). Every ASR decode call goes through it, so a
                retried attempt reads back the chunks a killed one finished. ``None`` (the
                Dramatiq path) decodes directly, exactly as before.

        Returns:
            TranscriptionResult with timing metrics in metadata["timing"]
        """
        pipeline_start = time.time()
        spec = pipeline_config.spec
        timing = TimingMetrics()
        pin_slugs: list[str] = []

        def update_progress(pct: int) -> None:
            if progress_callback:
                progress_callback(pct)

        try:
            update_progress(5)

            # ----------------------------------------------------------
            # Step 1: Load models
            # ----------------------------------------------------------
            logger.debug("stt.batch.models_loading", extra={"job": redact_id(job_id)})
            model_start = time.time()
            models = await self._load_models(
                pipeline_config, provider_overrides=provider_overrides, model_configs=model_configs
            )
            timing.model_loading_seconds = time.time() - model_start

            asr_model = models.get("asr")
            vad_model = models.get("vad")
            denoise_model = models.get("denoise")

            # Pin all loaded pipeline models for the job duration.
            pin_slugs = [
                m.model_slug
                for m in (asr_model, vad_model, denoise_model)
                if m is not None and getattr(m, "model_slug", None)
            ]
            if pin_slugs:
                await get_model_cache().pin_many(pin_slugs)

            if asr_model is None:
                raise TranscriptionError(
                    f"ASR model not loaded for pipeline {pipeline_config.slug}"
                )

            update_progress(20)

            # ----------------------------------------------------------
            # Step 2: Preprocess audio
            # ----------------------------------------------------------
            logger.debug("stt.batch.preprocessing", extra={"job": redact_id(job_id)})
            preprocess_start = time.time()
            preprocessor = get_preprocessor()
            processed = await preprocessor.process(
                audio_bytes=audio_bytes,
                config=spec.preprocessing,
                vad_model=vad_model,
                denoise_model=denoise_model,
            )
            timing.preprocessing_seconds = time.time() - preprocess_start

            update_progress(35)

            # ----------------------------------------------------------
            # Step 2b: Prepare diarization
            # ----------------------------------------------------------
            inline_identifier: Any = None
            inline_diarization_config: Any = None
            # TASK-1048 — optional stages that switched themselves off for this job; reported
            # to the gateway in `result.metadata["degradations"]` (reason strings are the
            # `ASR_RUNTIME_DEGRADED_REASONS` vocabulary). A degraded stage never fails the job.
            degradations: list[str] = []
            if spec.diarization.enabled and tenant_id:
                try:
                    from ..diarization.embedding_service import create_embedding_service
                    from ..diarization.speaker_identifier import SpeakerIdentifier
                    from ..diarization.speaker_tracker import SpeakerTracker

                    embedding_slug = _embedding_slug(pipeline_config)
                    hf_model_id = _embedding_model_id(pipeline_config, model_configs)
                    if not hf_model_id:
                        # TASK-887 — fail closed. The platform singleton that used to serve
                        # here embedded into a space no agent had chosen, so its matches were
                        # meaningless; `buildResolvedAsrSpec` refuses an agent that enables
                        # embedding diarization without naming a model, so reaching this means
                        # the job's spec does not carry the model it names.
                        raise ValueError("no speaker-embedding model is bound to this job")
                    logger.info("[%s] Using agent diarization model: %s", job_id, hf_model_id)
                    emb_service = create_embedding_service(hf_model_id=hf_model_id)
                    await emb_service.initialize()

                    seg_service = None
                    if spec.diarization.enable_segmentation_refinement:
                        try:
                            seg_model_id = None
                            if pipeline_config.spec.models.segmentation:
                                seg_ref = pipeline_config.spec.models.segmentation
                                if seg_ref.is_inline and seg_ref.inline:
                                    seg_model_id = seg_ref.inline.hf_model_id
                            if seg_model_id:
                                from ..diarization.segmentation_service import SegmentationService

                                seg_service = SegmentationService(hf_model_id=seg_model_id)
                                await seg_service.initialize()
                        except Exception:
                            logger.warning(
                                "[%s] Failed to load segmentation model", job_id, exc_info=True
                            )

                    tracker = SpeakerTracker(
                        max_speakers=spec.diarization.max_speakers,
                        max_embeddings_per_speaker=spec.diarization.max_embeddings_per_speaker,
                    )
                    self._seed_voice_profiles(tracker, voice_profiles, embedding_slug, job_id)
                    inline_identifier = SpeakerIdentifier(
                        tracker=tracker,
                        embedding_service=emb_service,
                        segmentation_service=seg_service,
                        config=spec.diarization,
                    )
                    inline_diarization_config = spec.diarization
                    logger.info("[%s] Inline diarization ready", job_id)
                except Exception as e:
                    logger.warning(
                        "stt.batch.inline_diarization_unavailable",
                        extra={"job": redact_id(job_id), "error": e},
                    )
                    inline_identifier = None

            # ----------------------------------------------------------
            # Step 3: Run ASR inference
            # ----------------------------------------------------------
            effective_chunk_cb = chunk_callback

            logger.debug("stt.batch.asr_running", extra={"job": redact_id(job_id)})
            inference_start = time.time()

            # TASK-880 — the AGENT's literal prompt is the only prompt channel
            # whisper.cpp has now that the hardcoded consultation line and its
            # `stt.whisperCpp.consultationPromptEnabled` flag are gone. The streaming path
            # already preferred it (`session_manager._load_asr_pipeline`); this path did
            # not, so a batch job on an agent with an `instruction.initialPrompt` decoded
            # with no prior context at all. The template-id lookup (a DB read) went with
            # the pre-agent pipeline path (TASK-1006).
            prompt_text = getattr(spec.inference, "initial_prompt_text", None)
            initial_prompt: str | None = (
                prompt_text if isinstance(prompt_text, str) and prompt_text else None
            )

            # TTFW tracker: records wall-clock time when the first
            # transcribed word becomes available (set inside inference).
            first_word_time: list[float] = []  # mutable container for closure

            def _on_first_word() -> None:
                """Record TTFW once, on the first non-empty chunk."""
                if not first_word_time:
                    first_word_time.append(time.time())

            # Per-model running gauge + inference latency for the
            # ASR model (e.g. whisper-large-v3-turbo). The context manager is
            # exception-safe so the gauge never leaks on inference failure.
            with track_model_inference(asr_model.model_slug):
                if (
                    processed.vad_applied
                    and processed.segments
                    and not _sarvam_needs_whole_file(asr_model, spec.inference)
                ):
                    # Per-segment ASR — transcribe each speech segment independently
                    # with sub-splitting for segments > chunk_length_s
                    raw_result = await self._run_per_segment_inference(
                        processed.samples,
                        processed.sample_rate,
                        processed.segments,
                        asr_model,
                        spec.inference,
                        job_id=job_id,
                        progress_callback=lambda p: update_progress(35 + int(p * 0.4)),
                        chunk_callback=effective_chunk_cb,
                        first_word_hook=_on_first_word,
                        initial_prompt=initial_prompt,
                        inline_identifier=inline_identifier,
                        inline_diarization_config=inline_diarization_config,
                        segment_merge_config=spec.postprocessing.segment_merge,
                        tenant_id=tenant_id,
                        **({"decode_memo": decode_memo} if decode_memo is not None else {}),
                    )
                else:
                    # Full-audio ASR (no VAD, no segments detected, or a Sarvam job whose
                    # per-segment calls would each become an async batch job — BUG-058)
                    # TASK-1184 — the whole file is ONE decode chunk on this path.
                    raw_result = await self._decode(
                        decode_memo,
                        (0, len(processed.samples)),
                        lambda: self._run_inference(
                            processed.samples,
                            processed.sample_rate,
                            asr_model,
                            spec.inference,
                            progress_callback=lambda p: update_progress(35 + int(p * 0.4)),
                            chunk_callback=effective_chunk_cb,
                            first_word_hook=_on_first_word,
                            prompt=compose_prompt(initial_prompt, None),
                            initial_prompt=initial_prompt,
                            tenant_id=tenant_id,
                        ),
                    )

            timing.inference_seconds = time.time() - inference_start

            # No segment can end after the audio does. The per-segment path
            # already bounded each VAD segment by the buffer it handed the engine;
            # this is the same rule for the full-audio path, and it runs BEFORE
            # diarization because `_attach_speaker_metadata_to_segments` scores
            # speakers by temporal overlap — a padded 30 s span overlaps every
            # speaker turn in the clip and picks the wrong one.
            _clamp_segment_times(raw_result.segments, processed.duration_seconds)

            # Compute TTFW — actual time from pipeline start to first word
            if first_word_time:
                timing.ttfw_seconds = first_word_time[0] - pipeline_start
            else:
                # Fallback: no text produced — TTFW = total inference
                timing.ttfw_seconds = time.time() - pipeline_start

            # Extract per-segment latencies if available (from per-segment ASR)
            if raw_result.model_output is not None and isinstance(raw_result.model_output, dict):
                timing.segment_latencies = raw_result.model_output.get("segment_latencies", [])

            update_progress(75)

            # ----------------------------------------------------------
            # Step 4: Collect diarization
            # ----------------------------------------------------------
            diarization_meta: dict[str, Any] = {}
            diarization_start = time.time()

            _inline_ran = (
                inline_identifier is not None
                and isinstance(raw_result.model_output, dict)
                and raw_result.model_output.get("inline_diarized_segments")
            )

            if _inline_ran:
                tracker = inline_identifier._tracker
                speaker_ids = list(getattr(tracker, "speaker_ids", []))
                inline_diar_segments = raw_result.model_output.get("inline_diarized_segments", [])
                new_count = raw_result.model_output.get("inline_new_speakers", 0)

                if speaker_ids:
                    diarization_meta = {
                        "speakers_detected": len(speaker_ids),
                        "new_speakers_created": new_count,
                        "speaker_ids": speaker_ids,
                    }
                    if inline_diar_segments:
                        self._attach_speaker_metadata_to_segments(
                            raw_result.segments, inline_diar_segments
                        )
                    logger.info(
                        "[%s] Inline diarization: %d speakers detected",
                        job_id,
                        len(speaker_ids),
                    )
            elif spec.diarization.enabled and tenant_id:
                diarization_segments = raw_result.segments
                if processed.vad_applied and processed.segments:
                    diarization_segments = [
                        {
                            "start": seg.start_time,
                            "end": seg.end_time,
                            "text": "",
                            "is_speech": seg.is_speech,
                        }
                        for seg in processed.segments
                        if seg.is_speech
                    ]
                elif not processed.vad_applied:
                    logger.warning(
                        "stt.batch.diarization_vad_fallback", extra={"job": redact_id(job_id)}
                    )
                    try:
                        from ..vad.silero_service import get_vad_service

                        vad_svc = get_vad_service()
                        if not vad_svc.is_loaded:
                            await vad_svc.initialize()
                        vad_result = vad_svc.detect_speech(
                            processed.samples,
                            processed.sample_rate,
                        )
                        diarization_segments = [
                            {
                                "start": s.start_time,
                                "end": s.end_time,
                                "text": "",
                                "is_speech": True,
                            }
                            for s in vad_result.segments
                        ]
                    except Exception as e:
                        logger.warning(
                            "stt.batch.vad_fallback_failed",
                            extra={"job": redact_id(job_id), "error": e},
                        )
                        if "vad_unavailable" not in degradations:
                            degradations.append("vad_unavailable")

                logger.debug("stt.batch.diarization_running", extra={"job": redact_id(job_id)})
                diarization_raw = RawTranscription(text="", segments=diarization_segments)
                try:
                    diarization_meta = await self._run_diarization(
                        processed.samples,
                        processed.sample_rate,
                        diarization_raw,
                        tenant_id,
                        consultation_id,
                        spec.diarization,
                        pipeline_config,
                        model_configs=model_configs,
                        voice_profiles=voice_profiles,
                    )
                    if diarization_segments is not raw_result.segments:
                        self._attach_speaker_metadata_to_segments(
                            raw_result.segments, diarization_raw.segments
                        )
                except Exception as e:
                    logger.warning(
                        "stt.batch.diarization_failed", extra={"job": redact_id(job_id), "error": e}
                    )
                    if "diarization_unavailable" not in degradations:
                        degradations.append("diarization_unavailable")

            timing.diarization_seconds = time.time() - diarization_start

            update_progress(85)

            # ----------------------------------------------------------
            # Step 4b: Upload processed audio (before postprocessing)
            # ----------------------------------------------------------
            if blob_service is not None:
                try:
                    processed_filename = audio_filename or "complete.wav"
                    processed_bytes = processed.get_vad_merged_wav_bytes()
                    if processed_bytes is None:
                        processed_bytes = processed.to_wav_bytes()
                    await blob_service.upload_processed_audio(
                        audio_bytes=processed_bytes,
                        tenant_id=tenant_id,
                        job_id=job_id,
                        filename=processed_filename,
                    )
                except Exception as e:
                    logger.warning(
                        "stt.batch.processed_audio_upload_failed",
                        extra={"job": redact_id(job_id), "error": e},
                    )

            # ----------------------------------------------------------
            # Step 5: Postprocess
            # ----------------------------------------------------------
            logger.debug("stt.batch.postprocessing", extra={"job": redact_id(job_id)})
            postprocess_start = time.time()
            # Off the event loop: punctuation is CPU-bound and synchronous (76–103 s for a
            # 52-min transcript), and the Temporal activity heartbeats from this loop, so
            # running it inline starved the heartbeat and cancelled the job (F-T2R-1).
            result = await asyncio.to_thread(
                self._postprocess,
                raw_result,
                spec.postprocessing,
                processed.duration_seconds,
            )
            timing.postprocessing_seconds = time.time() - postprocess_start

            # ----------------------------------------------------------
            # Finalize timing and metadata
            # ----------------------------------------------------------
            timing.total_seconds = time.time() - pipeline_start
            result.processing_time_seconds = timing.total_seconds
            # Usage-ledger attribution, forwarded as typed
            # top-level fields on the complete_job() gateway callback (never
            # inside result.metadata — see TranscriptionResult.engine).
            _asr_model_config = (model_configs or {}).get(asr_model.model_slug)
            result.engine, result.deployment, result.connection_id = resolve_usage_attribution(
                asr_model.format,
                provider_overrides,
                connection_key=getattr(_asr_model_config, "connection_key", None),
                connection_id=getattr(_asr_model_config, "connection_id", None),
            )
            # TASK-959 §3.2 — the device this job OCCUPIED decides which compute
            # unit the gateway emits for `processing_time_seconds`, which it has
            # stored since TASK-874 and until now could not price. A cloud engine's
            # loader stamps "cloud", which normalises to `cpu`: what was occupied
            # HERE is the calling service waiting on the vendor.
            result.device = normalize_device(asr_model.device)
            # TASK-959 §4.2 — bytes the cloud adapters measured; `None` throughout
            # on a self-hosted engine, which made no third-party call.
            result.request_bytes = raw_result.request_bytes
            result.response_bytes = raw_result.response_bytes
            result.byte_source = raw_result.byte_source
            # TASK-1188 P3-OD-2 — a remote engine's measured decode time (the vLLM pool).
            result.engine_ms = raw_result.engine_ms
            result.engine_device = raw_result.engine_device
            result.metadata["job_id"] = job_id
            result.metadata["pipeline"] = pipeline_config.slug
            result.metadata["timing"] = timing
            if diarization_meta:
                result.metadata["diarization"] = diarization_meta
            if degradations:
                result.metadata["degradations"] = list(degradations)

            # Include per-segment results when available
            if (
                raw_result.model_output is not None
                and isinstance(raw_result.model_output, dict)
                and "per_segment_results" in raw_result.model_output
            ):
                per_segment_results = raw_result.model_output["per_segment_results"]
                if isinstance(per_segment_results, list):
                    self._attach_speaker_metadata_to_segments(
                        per_segment_results, raw_result.segments
                    )
                result.metadata["per_segment_results"] = per_segment_results

            update_progress(100)

            # Wire the (previously dead) transcription domain metrics.
            # audio_seconds feeds stt_audio_duration_seconds (_sum/60 = the
            # platform "transcription minutes" signal).
            record_transcription(
                pipeline=pipeline_config.slug,
                engine=getattr(asr_model.format, "value", str(asr_model.format)),
                status="success",
                latency_seconds=timing.total_seconds,
                audio_seconds=processed.duration_seconds,
            )

            logger.info(
                "stt.batch.transcribed",
                extra={
                    "job": redact_id(job_id),
                    "chars": len(result.text),
                    "processingS": round(result.processing_time_seconds, 2),
                    "ttfwS": round(timing.ttfw_seconds, 2),
                    "preprocessS": round(timing.preprocessing_seconds, 2),
                    "inferenceS": round(timing.inference_seconds, 2),
                    "diarizationS": round(timing.diarization_seconds, 2),
                },
            )

            return result

        except Exception as e:
            logger.error(
                "stt.batch.transcription_failed",
                extra={"job": redact_id(job_id), "error_type": type(e).__name__},
            )
            # Record the failed job + error type (engine is "unknown"
            # when the failure happened before the ASR model resolved).
            record_transcription(
                pipeline=pipeline_config.slug,
                engine="unknown",
                status="error",
                latency_seconds=time.time() - pipeline_start,
                audio_seconds=0.0,
            )
            record_transcription_error(
                pipeline=pipeline_config.slug,
                error_type=type(e).__name__,
            )
            # Preserve non-retryable failures (undecodable audio, bad config,
            # cancellation). Re-wrapping them as TranscriptionError made the
            # broker retry a file that can never succeed.
            if isinstance(e, NON_RETRYABLE_EXCEPTIONS):
                raise
            raise TranscriptionError(f"Transcription failed: {e}") from e
        finally:
            # Release pins so idle TTL can apply after the job.
            if pin_slugs:
                try:
                    await get_model_cache().unpin_many(pin_slugs)
                except Exception:
                    logger.warning("[%s] Failed to unpin pipeline models", job_id, exc_info=True)

    @staticmethod
    def _seed_voice_profiles(
        tracker: Any,
        voice_profiles: list[dict[str, Any]] | None,
        model_slug: str | None,
        log_context: str | None,
    ) -> dict[str, object]:
        """Register the job's gateway-pushed voice profiles on ``tracker``.

        TASK-887 — replaced ``_preseed_speaker``, which read the consultation's doctor and
        their embedding straight out of Postgres. The gateway resolves the profiles for the
        job's user, filtered to the agent's embedding model, and pushes them on the Dramatiq
        message; nothing here touches a database.
        """
        from ..diarization.preseed import seed_voice_profiles

        return seed_voice_profiles(
            tracker, voice_profiles, model_slug=model_slug, log_context=log_context
        )

    async def _run_diarization(
        self,
        samples: np.ndarray,
        sample_rate: int,
        raw_result: RawTranscription,
        tenant_id: str,
        consultation_id: str | None,
        config: Any,
        pipeline_config: PipelineConfig | None = None,
        model_configs: dict[str, AiModelConfig] | None = None,
        voice_profiles: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Run speaker diarization on transcription segments.

        TASK-887 — the embedding model is the AGENT's (``ResolvedAsrSpec.models.embedding``),
        resolved from the job's pre-resolved ``model_configs`` when the ref is a slug. There is
        no singleton fallback: without a bound model there is no space to diarize in.

        Returns metadata dict with speaker info.
        """
        from ..diarization.embedding_service import create_embedding_service
        from ..diarization.speaker_identifier import SpeakerIdentifier
        from ..diarization.speaker_tracker import SpeakerTracker

        embedding_slug = _embedding_slug(pipeline_config)
        hf_model_id = _embedding_model_id(pipeline_config, model_configs)
        if not hf_model_id:
            logger.warning("No speaker-embedding model is bound; skipping diarization")
            return {}
        logger.info("Using agent diarization model: %s", hf_model_id)
        emb_service = create_embedding_service(hf_model_id=hf_model_id)
        await emb_service.initialize()

        seg_service = None
        if config.enable_segmentation_refinement:
            try:
                seg_model_id = None
                if pipeline_config and pipeline_config.spec.models.segmentation:
                    seg_ref = pipeline_config.spec.models.segmentation
                    if seg_ref.is_inline and seg_ref.inline:
                        seg_model_id = seg_ref.inline.hf_model_id
                if seg_model_id:
                    from ..diarization.segmentation_service import SegmentationService

                    seg_service = SegmentationService(hf_model_id=seg_model_id)
                    await seg_service.initialize()
            except Exception:
                logger.warning(
                    "Failed to load segmentation model for batch diarization", exc_info=True
                )

        # Create per-job tracker + identifier
        tracker = SpeakerTracker(
            max_speakers=config.max_speakers,
            max_embeddings_per_speaker=config.max_embeddings_per_speaker,
        )
        self._seed_voice_profiles(tracker, voice_profiles, embedding_slug, consultation_id)
        identifier = SpeakerIdentifier(
            tracker=tracker,
            embedding_service=emb_service,
            segmentation_service=seg_service,
            config=config,
        )

        new_count = 0
        speaker_ids_set: set[str] = set()
        max_emb_samples = int(5.0 * sample_rate)

        for i, seg in enumerate(raw_result.segments):
            seg_start = float(seg.get("start", 0.0))
            seg_end = float(seg.get("end", seg_start))
            duration = seg_end - seg_start

            if duration < config.min_segment_duration_s:
                continue

            start_idx = int(seg_start * sample_rate)
            end_idx = int(seg_end * sample_rate)
            seg_samples = samples[start_idx:end_idx][:max_emb_samples]

            if len(seg_samples) == 0:
                continue

            try:
                emb = await emb_service.extract_from_samples(seg_samples, sample_rate)
                result = await identifier.identify(
                    emb,
                    samples=seg_samples,
                    sample_rate=sample_rate,
                    config=config,
                )

                if isinstance(result, list):
                    if result:
                        raw_result.segments[i]["speaker_id"] = result[0].speaker_id
                        raw_result.segments[i]["speaker_confidence"] = result[0].speaker_confidence
                        if result[0].speaker_id:
                            speaker_ids_set.add(result[0].speaker_id)
                        if result[0].speaker_confidence is None:
                            new_count += 1
                else:
                    raw_result.segments[i]["speaker_id"] = result.speaker_id
                    raw_result.segments[i]["speaker_confidence"] = result.confidence
                    if result.speaker_id:
                        speaker_ids_set.add(result.speaker_id)
                    if result.is_new_speaker:
                        new_count += 1
            except Exception:
                logger.warning(
                    "Segment diarization failed for [%.2f-%.2f]",
                    seg_start,
                    seg_end,
                    exc_info=True,
                )
                continue

        return {
            "speakers_detected": len(speaker_ids_set),
            "new_speakers_created": new_count,
            "speaker_ids": list(speaker_ids_set),
        }

    @staticmethod
    def _segment_overlap(
        start_a: float,
        end_a: float,
        start_b: float,
        end_b: float,
    ) -> float:
        """Return overlap duration (seconds) between two time intervals."""
        return max(0.0, min(end_a, end_b) - max(start_a, start_b))

    def _attach_speaker_metadata_to_segments(
        self,
        per_segment_results: list[dict[str, Any]],
        diarized_segments: list[dict[str, Any]],
    ) -> None:
        """Attach best-effort speaker metadata to per-segment results.

        Diarization annotates ``raw_result.segments`` with ``speaker_id`` and
        ``speaker_confidence``. This helper projects those annotations into
        ``per_segment_results`` by selecting the speaker with the largest time
        overlap for each segment interval.

        Both sides are read through ``_segment_bounds`` because the two shapes this
        is called with spell their times differently: ``per_segment_results`` uses
        ``start_time``/``end_time``, ENGINE segments use ``start``/``end``. Reading
        only the first spelling made two of the three call sites — both of the ones
        that label ``raw_result.segments`` — silently do nothing: every segment
        measured 0.0–0.0, hit the ``seg_end <= seg_start`` guard and was skipped, so
        a diarization run that had correctly identified (and matched) its speakers
        wrote none of them onto the transcript.
        """
        if not per_segment_results or not diarized_segments:
            return

        for per_seg in per_segment_results:
            seg_start, seg_end = _segment_bounds(per_seg)
            if seg_end <= seg_start:
                continue

            best_speaker: str | None = None
            best_overlap = 0.0
            best_confidence: float | None = None

            for diarized in diarized_segments:
                speaker_id = diarized.get("speaker_id")
                if not isinstance(speaker_id, str) or not speaker_id:
                    continue

                diarized_start, diarized_end = _segment_bounds(diarized)
                overlap = self._segment_overlap(
                    seg_start,
                    seg_end,
                    diarized_start,
                    diarized_end,
                )
                if overlap <= 0:
                    continue

                confidence_raw = diarized.get("speaker_confidence")
                confidence: float | None = None
                if isinstance(confidence_raw, (int, float)):
                    confidence = float(confidence_raw)

                if overlap > best_overlap:
                    best_overlap = overlap
                    best_speaker = speaker_id
                    best_confidence = confidence

            if best_speaker:
                per_seg["speaker_id"] = best_speaker
                if best_confidence is not None:
                    per_seg["speaker_confidence"] = round(best_confidence, 4)

    async def _load_models(
        self,
        pipeline: PipelineConfig,
        provider_overrides: dict[str, Any] | None = None,
        model_configs: dict[str, AiModelConfig] | None = None,
    ) -> dict[str, LoadedModel | None]:
        """Load all models required by pipeline.

        Handles both slug references (resolved from ``model_configs``) and inline model
        definitions.

        ``provider_overrides`` carries per-tenant BYO cloud creds; for
        a cloud ASR engine WITH overrides the ASR load bypasses the shared
        by-slug cache and calls the loader directly (a tenant key must never be
        cached under a slug and served to another tenant). Env-only keeps the
        existing cache path byte-identical.
        """
        cache = get_model_cache()
        model_refs = pipeline.spec.models

        # TASK-861 — the job's resolved spec hands every model config in. TASK-1006 —
        # there is no registry to fall back on: a slug it does not carry is not found.
        if model_configs is None:
            model_configs = {}

        models: dict[str, LoadedModel | None] = {}

        # TASK-977 (D-4) — a DISABLED stage loads no weights, on this path too. Read
        # defensively: the fallback is each stage's own dataclass default, so a spec
        # carrying no `preprocessing` block behaves like a default `PipelineSpec`.
        _preprocessing = getattr(pipeline.spec, "preprocessing", None)
        _vad_enabled = bool(getattr(getattr(_preprocessing, "vad", None), "enabled", False))
        _denoise_enabled = bool(getattr(getattr(_preprocessing, "denoise", None), "enabled", False))

        # Load ASR model (required)
        asr_ref = model_refs.asr
        # Capability sanity check for the batch mode: a
        # platform/engine mismatch warns loudly here at load time
        # (observability-first, never blocks — see processors/binding.py).
        try:
            from ..processors.asr_engines import ASR_FORMAT_TO_NAME
            from ..processors.binding import resolve_engine_binding

            _engine_fmt = asr_ref.inline.engine if asr_ref.is_inline and asr_ref.inline else None
            _engine_name = ASR_FORMAT_TO_NAME.get(_engine_fmt) if _engine_fmt else None
            if _engine_name is not None:
                resolve_engine_binding("asr", _engine_name, mode="batch")
        except Exception:  # noqa: BLE001 — advisory only, never block loading
            logger.debug("Batch engine capability check skipped", exc_info=True)
        # Cloud BYOK: which format does this ASR ref bind?
        _asr_format = asr_ref.inline.engine if asr_ref.is_inline and asr_ref.inline else None
        if _asr_format is None and asr_ref.slug and asr_ref.slug in model_configs:
            _asr_format = getattr(model_configs[asr_ref.slug], "format", None)
            # TASK-1021 / TASK-1150 — a vLLM or OpenAI-compatible row keeps its artifact
            # format; its engine is its library.
            _asr_format = served_engine_format(model_configs[asr_ref.slug]) or _asr_format
        _asr_cloud_byok = bool(provider_overrides) and _asr_format in _UNCACHED_OVERRIDE_ASR_FORMATS

        if _asr_cloud_byok:
            # Bypass the by-slug cache so the injected key reaches the loader.
            if asr_ref.is_inline and asr_ref.inline:
                _asr_config = asr_ref.inline.to_ai_model_config(
                    ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION
                )
            elif asr_ref.slug and asr_ref.slug in model_configs:
                _asr_config = model_configs[asr_ref.slug]
            else:
                raise TranscriptionError("ASR model is required but not specified")
            # Typed Any: the cloud loaders accept ``provider_overrides`` (the base
            # ``load`` abstractmethod does not declare it — a superset param).
            _loader: Any = (
                cache.loader_for(_asr_config)
                if is_library_selected(_asr_config)
                else cache._get_loader(_asr_config.format)
            )
            if _loader is None:
                raise TranscriptionError(
                    f"No loader available for cloud ASR format {_asr_config.format}"
                )
            logger.info("stt.batch.cloud_asr_loading", extra={"model": _asr_config.slug})
            models["asr"] = await _loader.load(_asr_config, provider_overrides=provider_overrides)
        elif asr_ref.is_inline and asr_ref.inline:
            # Inline model definition
            logger.info("stt.batch.asr_model_loading", extra={"model": asr_ref.inline.hf_model_id})
            models["asr"] = await cache.get_or_load_inline(
                asr_ref.inline, ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION
            )
        elif asr_ref.slug:
            # Slug reference, resolved from the job's spec
            if asr_ref.slug in model_configs:
                models["asr"] = await cache.get_or_load(model_configs[asr_ref.slug])
            else:
                raise TranscriptionError(f"ASR model '{asr_ref.slug}' not found in registry")
        else:
            raise TranscriptionError("ASR model is required but not specified")

        # Load VAD model (optional)
        if model_refs.vad and _vad_enabled:
            vad_ref = model_refs.vad
            try:
                if vad_ref.is_inline and vad_ref.inline:
                    logger.info(
                        "stt.batch.vad_model_loading", extra={"model": vad_ref.inline.hf_model_id}
                    )
                    models["vad"] = await cache.get_or_load_inline(
                        vad_ref.inline, ModelTaskType.VOICE_ACTIVITY_DETECTION
                    )
                elif vad_ref.slug and vad_ref.slug in model_configs:
                    models["vad"] = await cache.get_or_load(model_configs[vad_ref.slug])
                else:
                    logger.warning(
                        "stt.batch.vad_model_not_found", extra={"model": vad_ref.identifier}
                    )
                    models["vad"] = None
            except Exception as e:
                logger.warning("stt.batch.vad_model_load_failed", extra={"error": e})
                models["vad"] = None
        else:
            if model_refs.vad:
                logger.debug("Skipping the VAD model load: the stage is disabled")
            models["vad"] = None

        # Load denoise model (optional)
        if model_refs.denoise and _denoise_enabled:
            denoise_ref = model_refs.denoise
            try:
                if denoise_ref.is_inline and denoise_ref.inline:
                    logger.info(
                        "stt.batch.denoise_model_loading",
                        extra={"model": denoise_ref.inline.hf_model_id},
                    )
                    models["denoise"] = await cache.get_or_load_inline(
                        denoise_ref.inline, ModelTaskType.AUDIO_TO_AUDIO
                    )
                elif denoise_ref.slug and denoise_ref.slug in model_configs:
                    models["denoise"] = await cache.get_or_load(model_configs[denoise_ref.slug])
                else:
                    logger.warning(
                        "stt.batch.denoise_model_not_found", extra={"model": denoise_ref.identifier}
                    )
                    models["denoise"] = None
            except Exception as e:
                logger.warning("stt.batch.denoise_model_load_failed", extra={"error": e})
                models["denoise"] = None
        else:
            if model_refs.denoise:
                logger.debug("Skipping the denoise model load: the stage is disabled")
            models["denoise"] = None

        return models

    @staticmethod
    def _normalize_whisper_offsets(
        offsets: list[dict[str, Any]],
        time_offset: float = 0.0,
    ) -> list[dict[str, Any]]:
        """Convert Whisper offset format to standard word timestamp dicts.

        Whisper's ``processor.decode(output_offsets=True)`` returns::

            [{"text": "Hello", "timestamp": (0.0, 2.5)}, ...]

        But ``_postprocess()`` expects::

            [{"text": "Hello", "start": 0.0, "end": 2.5}, ...]

        This method normalises the format and applies an optional
        ``time_offset`` (used when transcribing audio in chunks so that
        timestamps reflect the position in the full audio, not the chunk).

        Args:
            offsets: List of Whisper offset dicts with ``"timestamp"`` tuples.
            time_offset: Seconds to add to every timestamp (chunk start time).

        Returns:
            List of normalised word timestamp dicts.
        """
        normalized: list[dict[str, Any]] = []
        for entry in offsets:
            ts = entry.get("timestamp", (0.0, 0.0))
            if isinstance(ts, (list, tuple)) and len(ts) == 2:
                start, end = ts
            else:
                start, end = 0.0, 0.0
            # Whisper may return None for the last chunk boundary
            start = (start if start is not None else 0.0) + time_offset
            end = (end if end is not None else start) + time_offset
            word_text = (entry.get("text", "") or "").strip()
            normalized.append(
                {
                    "text": word_text,
                    "word": word_text,
                    "start": start,
                    "end": end,
                    "confidence": 1.0,
                }
            )
        return normalized

    @staticmethod
    def _build_single_segment(
        text: str,
        start_time: float,
        end_time: float,
        english_text: str | None = None,
    ) -> list[dict[str, Any]]:
        """Build a single sentence/segment entry when only full-text output exists."""
        cleaned = text.strip()
        if not cleaned:
            return []

        segment: dict[str, Any] = {
            "text": cleaned,
            "start": start_time,
            "end": end_time,
        }
        if english_text:
            segment["english_text"] = english_text.strip()
        return [segment]

    @staticmethod
    def _decode_whisper_text(processor: Any, generated_ids: Any) -> str:
        """Decode generated token IDs into plain text."""
        return cast(str, processor.batch_decode(generated_ids, skip_special_tokens=True)[0].strip())

    @staticmethod
    def _inspect_processor_language_support(processor: Any) -> tuple[bool, bool]:
        """Return ``(supports_language, requires_language)`` for a processor."""
        try:
            signature = inspect.signature(processor.__call__)
        except (TypeError, ValueError):
            return False, False

        language_param = signature.parameters.get("language")
        if language_param is None:
            return False, False

        requires_language = language_param.default is inspect.Signature.empty
        return True, requires_language

    @staticmethod
    def _processor_accepts_kwarg(processor: Any, kwarg: str) -> bool:
        """Return True if ``processor.__call__`` accepts ``kwarg``.

        Conservatively returns True when the signature cannot be introspected
        or when the callable exposes ``**kwargs``, so callers don't drop valid
        arguments for unusual processor wrappers.
        """
        try:
            signature = inspect.signature(processor.__call__)
        except (TypeError, ValueError):
            return True

        parameters = signature.parameters
        if kwarg in parameters:
            return True
        return any(p.kind is inspect.Parameter.VAR_KEYWORD for p in parameters.values())

    def _prepare_asr_inputs(
        self,
        processor: Any,
        samples: np.ndarray,
        sample_rate: int,
        *,
        language: str | None,
        code_switching: bool,
        return_attention_mask: bool = False,
    ) -> dict[str, Any]:
        """Build processor inputs while handling processor-specific language args."""
        supports_language, requires_language = self._inspect_processor_language_support(processor)

        if requires_language and language is None:
            raise TranscriptionError(
                "ASR processor requires inference language, but inference.language is not set."
            )

        processor_kwargs: dict[str, Any] = {
            "sampling_rate": sample_rate,
            "return_tensors": "pt",
        }
        if return_attention_mask and self._processor_accepts_kwarg(
            processor, "return_attention_mask"
        ):
            processor_kwargs["return_attention_mask"] = True
        # A configured language is always pinned (passed to
        # the processor), including when code_switching is enabled
        # (code_switching is retained in the signature for call-site
        # compatibility but no longer gates the language kwarg).
        if supports_language and language is not None:
            processor_kwargs["language"] = language

        return cast(dict[str, Any], processor(samples, **processor_kwargs))

    def _generate_english_translation(
        self,
        model: Any,
        processor: Any,
        inputs: dict[str, Any],
        base_generate_kwargs: dict[str, Any],
    ) -> str | None:
        """Best-effort Whisper translation to English for one segment/chunk."""
        translate_kwargs = {k: v for k, v in base_generate_kwargs.items() if k != "language"}
        translate_kwargs["task"] = "translate"
        translate_kwargs["language"] = "en"

        try:
            translated_ids = model.generate(
                **inputs,
                **translate_kwargs,
            )
            translated = self._decode_whisper_text(processor, translated_ids)
        except Exception as e:
            logger.debug("English translation generation failed: %s", e)
            return None

        return translated or None

    @staticmethod
    async def _decode(
        decode_memo: Any | None,
        bounds: tuple[int, int],
        call: Callable[[], Awaitable[RawTranscription]],
    ) -> RawTranscription:
        """TASK-1184 — one ASR decode call, through the job's decode memo when there is one.

        Without a memo (the Dramatiq path) this is the call itself. With one (the Temporal
        activity), a chunk a previous attempt already decoded is read back instead.
        """
        if decode_memo is None:
            return await call()
        return cast(RawTranscription, await decode_memo.run(bounds, call))

    async def _run_per_segment_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        segments: list[AudioSegment],
        model: LoadedModel,
        config: Any,
        job_id: str = "",
        progress_callback: Callable[[float], None] | None = None,
        chunk_callback: Callable[[ChunkTranscriptionResult], Awaitable[None]] | None = None,
        first_word_hook: Callable[[], None] | None = None,
        initial_prompt: str | None = None,
        inline_identifier: Any | None = None,
        inline_diarization_config: Any | None = None,
        segment_merge_config: Any | None = None,
        tenant_id: str | None = None,
        decode_memo: Any | None = None,
    ) -> RawTranscription:
        """Run ASR inference on each VAD speech segment independently.

        When a speech segment is longer than ``chunk_length_s``, it is
        sub-split into overlapping sliding windows before transcription.
        This ensures every piece of audio sent to the ASR engine is
        under the Whisper context window limit, and enables near-real-
        time partial results via *chunk_callback*.

        Adjacent chunk texts are de-duplicated to remove repeated words
        caused by the stride overlap.

        Args:
            samples: Full audio as float32 numpy array.
            sample_rate: Sample rate.
            segments: VAD-detected speech segments (``AudioSegment``).
            model: ASR model.
            config: Inference configuration.
            job_id: Job ID for logging.
            progress_callback: Progress reporter (0.0–1.0).
            chunk_callback: Optional callback for near-real-time partial
                results after each chunk.
            first_word_hook: Called once when the first non-empty text is
                produced (for TTFW measurement).

        Returns:
            Merged ``RawTranscription`` with per-segment results.
            ``model_output`` contains ``{"segment_latencies": [...]}``.
        """
        settings = get_settings()
        chunk_length_s, stride_left, stride_right = _resolve_chunking(config)
        raw_carry = getattr(config, "prev_text_context_words", None)
        if isinstance(raw_carry, int) and not isinstance(raw_carry, bool):
            carry_max_words = max(0, raw_carry)
        else:
            carry_max_words = InferenceConfig().prev_text_context_words

        all_segments: list[dict[str, Any]] = []
        all_word_timestamps: list[dict[str, Any]] = []
        all_text_parts: list[str] = []
        segment_latencies: list[dict[str, Any]] = []
        per_segment_results: list[dict[str, Any]] = []
        detected_language: str | None = None
        detected_lang_prob: float | None = None
        global_chunk_idx = 0
        first_word_fired = False
        previous_segment_text: str = ""  # carry-forward across segments
        inline_diar_segments: list[dict[str, Any]] = []
        inline_new_speakers = 0

        speech_segments = [s for s in segments if s.is_speech]
        original_count = len(speech_segments)

        # Merge adjacent short segments to reduce generate() calls.
        # Each Whisper generate() incurs ~6s encoder overhead regardless of
        # audio length.  Merging 28 segments into ~4-5 chunks cuts total
        # inference time from ~180s to ~40s for 60s audio.
        # Per-pipeline override (postprocessing.segment_merge):
        # enabled True/False overrides the global setting gate; None inherits
        # it (the v1 behavior). gap/max values override when set.
        sm = segment_merge_config

        def _sm_num(value: Any) -> float | None:
            # isinstance gate — duck-typed test configs (MagicMock) must fall
            # back to the global values, matching the codebase's strict-gate
            # idiom for pipeline config reads.
            return (
                float(value)
                if isinstance(value, (int, float)) and not isinstance(value, bool)
                else None
            )

        sm_gap = _sm_num(getattr(sm, "gap_threshold_s", None))
        sm_max = _sm_num(getattr(sm, "max_duration_s", None))
        sm_enabled = getattr(sm, "enabled", None)
        merge_gap = sm_gap if sm_gap is not None else settings.segment_merge_gap_threshold_s
        merge_max = sm_max if sm_max is not None else chunk_length_s
        merge_enabled = (
            sm_enabled
            if isinstance(sm_enabled, bool)
            else settings.segment_merge_gap_threshold_s > 0
        )
        # An explicit per-pipeline `enabled: true` must not
        # be defeated by a global gap of 0 (the operator's way of disabling
        # merging globally): fall back to the historical default gap.
        if sm_enabled is True and merge_gap <= 0:
            merge_gap = 2.0
        if merge_enabled and merge_gap > 0 and len(speech_segments) > 1:
            from .segment_merger import merge_vad_segments

            speech_segments = merge_vad_segments(
                speech_segments,
                max_duration_s=merge_max,
                gap_threshold_s=merge_gap,
            )
            if len(speech_segments) < original_count:
                logger.info(
                    "[%s] Segment merge: %d VAD segments → %d inference chunks "
                    "(gap_threshold=%.1fs, max_duration=%.0fs)",
                    job_id,
                    original_count,
                    len(speech_segments),
                    merge_gap,
                    merge_max,
                )

        total = max(len(speech_segments), 1)

        async def _inline_diarize_chunk(
            chunk: ChunkTranscriptionResult,
            seg_audio: np.ndarray,
        ) -> None:
            """Diarize a single chunk inline and attach speaker metadata.

            Modifies *chunk* in-place with speaker_id/speaker_confidence.
            Also appends to *inline_diar_segments* for metadata collection.
            """
            nonlocal inline_new_speakers
            if inline_identifier is None or inline_diarization_config is None:
                return

            duration = chunk.end_time - chunk.start_time
            if duration < inline_diarization_config.min_segment_duration_s:
                return

            if len(seg_audio) == 0:
                return

            try:
                emb_svc = inline_identifier._embedding_service
                if emb_svc is None:
                    return

                max_emb_samples = int(5.0 * sample_rate)
                capped_audio = seg_audio[:max_emb_samples]

                emb = await emb_svc.extract_from_samples(
                    capped_audio,
                    sample_rate,
                    start_time=chunk.start_time,
                    end_time=chunk.end_time,
                )
                result = await inline_identifier.identify(
                    emb,
                    samples=capped_audio,
                    sample_rate=sample_rate,
                    config=inline_diarization_config,
                )

                from ..diarization.dto import SpeakerIdentification

                if isinstance(result, list):
                    # Ambiguous split - use first sub-segment's speaker
                    if result:
                        chunk.speaker_id = result[0].speaker_id
                        chunk.speaker_confidence = result[0].speaker_confidence
                        for sub in result:
                            if sub.speaker_confidence is None:
                                inline_new_speakers += 1
                            inline_diar_segments.append(
                                {
                                    "start": sub.start_time,
                                    "end": sub.end_time,
                                    "speaker_id": sub.speaker_id,
                                    "speaker_confidence": sub.speaker_confidence,
                                }
                            )
                elif isinstance(result, SpeakerIdentification):
                    chunk.speaker_id = result.speaker_id
                    chunk.speaker_confidence = result.confidence
                    if result.is_new_speaker:
                        inline_new_speakers += 1
                    inline_diar_segments.append(
                        {
                            "start": chunk.start_time,
                            "end": chunk.end_time,
                            "speaker_id": result.speaker_id,
                            "speaker_confidence": result.confidence,
                        }
                    )
            except Exception as e:
                logger.warning(
                    "[%s] Inline diarization failed for chunk [%.1f-%.1f]: %s",
                    job_id,
                    chunk.start_time,
                    chunk.end_time,
                    e,
                )

        for idx, seg in enumerate(speech_segments):
            start_sample = int(seg.start_time * sample_rate)
            end_sample = int(seg.end_time * sample_rate)
            segment_audio = samples[start_sample:end_sample]

            # Skip segments shorter than 0.25 seconds
            if len(segment_audio) < sample_rate // 4:
                continue

            seg_start_time = time.time()
            seg_text_parts: list[str] = []
            seg_word_ts: list[dict[str, Any]] = []
            seg_segments: list[dict[str, Any]] = []
            previous_chunk_text = ""

            # Compose prompt for this segment (predefined + carry-forward)
            segment_prompt = compose_prompt(initial_prompt, previous_segment_text or None)

            # ---- Sub-split long segments using sliding window ----
            seg_duration_s = seg.duration
            if seg_duration_s > chunk_length_s:
                # Segment exceeds chunk_length_s → sub-split
                stride_s = stride_left + stride_right
                step_s = chunk_length_s - stride_s
                chunk_samples = int(chunk_length_s * sample_rate)
                step_samples = int(step_s * sample_rate)
                sub_offset = 0
                _last_sub_chunk: ChunkTranscriptionResult | None = None
                _final_non_empty_emitted = False

                logger.info(
                    "[%s] VAD segment %d (%.1f–%.1fs, %.1fs) exceeds "
                    "chunk_length_s=%.0fs — sub-splitting into ~%d chunks",
                    job_id,
                    idx,
                    seg.start_time,
                    seg.end_time,
                    seg_duration_s,
                    chunk_length_s,
                    max(1, int(np.ceil((len(segment_audio) - chunk_samples) / step_samples)) + 1),
                )

                while sub_offset < len(segment_audio):
                    sub_end = min(sub_offset + chunk_samples, len(segment_audio))
                    sub_audio = segment_audio[sub_offset:sub_end]

                    # Skip sub-chunks shorter than 0.5s
                    if len(sub_audio) < sample_rate // 2:
                        break

                    try:
                        sub_result = await self._decode(
                            decode_memo,
                            (start_sample + sub_offset, start_sample + sub_end),
                            functools.partial(
                                self._run_inference,
                                sub_audio,
                                sample_rate,
                                model,
                                config,
                                prompt=segment_prompt,
                                initial_prompt=initial_prompt,
                                tenant_id=tenant_id,
                            ),
                        )
                    except Exception as e:
                        logger.warning(
                            "[%s] ASR failed for sub-chunk of segment %d: %s",
                            job_id,
                            idx,
                            e,
                        )
                        sub_offset += step_samples
                        continue

                    chunk_text = sub_result.text.strip()

                    # Capture language from sub-chunk result
                    if detected_language is None and sub_result.language:
                        detected_language = sub_result.language
                        detected_lang_prob = sub_result.language_probability

                    # De-duplicate overlap with previous chunk
                    if chunk_text and previous_chunk_text:
                        chunk_text = self._dedup_overlap(previous_chunk_text, chunk_text)

                    # Track TTFW
                    if chunk_text and not first_word_fired:
                        first_word_fired = True
                        if first_word_hook:
                            first_word_hook()

                    # Sub-chunk time in global audio timeline
                    sub_start_global = seg.start_time + sub_offset / sample_rate
                    sub_end_global = seg.start_time + sub_end / sample_rate

                    if chunk_text:
                        seg_text_parts.append(chunk_text)
                        previous_chunk_text = (
                            sub_result.text.strip()
                        )  # use original for dedup matching
                        # Update prompt for next sub-chunk with latest text
                        words = sub_result.text.strip().split()
                        carry = " ".join(words[-carry_max_words:]) if carry_max_words > 0 else ""
                        segment_prompt = compose_prompt(initial_prompt, carry)
                        sub_seg: dict[str, Any] = {
                            "text": chunk_text,
                            "start": sub_start_global,
                            "end": sub_end_global,
                        }
                        # Carry english_text from the sub-result segment when code-switching
                        if sub_result.segments:
                            for _s in sub_result.segments:
                                if isinstance(_s, dict) and _s.get("english_text"):
                                    sub_seg["english_text"] = _s["english_text"]
                                    break
                        seg_segments.append(sub_seg)

                    # Offset word timestamps to global timeline
                    time_offset = sub_start_global
                    for wt in sub_result.word_timestamps:
                        if isinstance(wt, dict):
                            wt["start"] = (
                                cast(float, wt.get("start", wt.get("start_time", 0.0)))
                                + time_offset
                            )
                            wt["end"] = (
                                cast(float, wt.get("end", wt.get("end_time", 0.0))) + time_offset
                            )
                            wt["start_time"] = wt["start"]
                            wt["end_time"] = wt["end"]
                            seg_word_ts.append(wt)

                    # Emit chunk callback
                    next_offset = sub_offset + step_samples
                    next_end = min(next_offset + chunk_samples, len(segment_audio))
                    is_last_sub = (
                        next_offset >= len(segment_audio)
                        or (next_end - next_offset) < sample_rate // 2
                    )
                    if chunk_callback:
                        chunk_result = ChunkTranscriptionResult(
                            chunk_index=global_chunk_idx,
                            text=chunk_text,
                            start_time=sub_start_global,
                            end_time=sub_end_global,
                            is_final=is_last_sub,
                            word_timestamps=sub_result.word_timestamps,
                            vad_segment_index=idx,
                        )
                        if chunk_result.is_final:
                            await _inline_diarize_chunk(chunk_result, sub_audio)
                        await chunk_callback(chunk_result)
                        if chunk_text:
                            _last_sub_chunk = chunk_result
                        if is_last_sub and chunk_text:
                            _final_non_empty_emitted = True

                    global_chunk_idx += 1
                    sub_offset += step_samples

                if chunk_callback and not _final_non_empty_emitted and _last_sub_chunk is not None:
                    _last_sub_chunk.is_final = True
                    await _inline_diarize_chunk(_last_sub_chunk, segment_audio)
                    await chunk_callback(_last_sub_chunk)

            else:
                # ---- Short segment: single inference call ----
                try:
                    seg_result = await self._decode(
                        decode_memo,
                        (start_sample, end_sample),
                        functools.partial(
                            self._run_inference,
                            segment_audio,
                            sample_rate,
                            model,
                            config,
                            prompt=segment_prompt,
                            initial_prompt=initial_prompt,
                            tenant_id=tenant_id,
                        ),
                    )
                except Exception as e:
                    logger.warning(
                        "[%s] ASR failed for segment [%.1f–%.1f]: %s",
                        job_id,
                        seg.start_time,
                        seg.end_time,
                        e,
                    )
                    continue

                chunk_text = seg_result.text.strip()

                # Track TTFW
                if chunk_text and not first_word_fired:
                    first_word_fired = True
                    if first_word_hook:
                        first_word_hook()

                if chunk_text:
                    seg_text_parts.append(chunk_text)

                # Capture language from segment result
                if detected_language is None and seg_result.language:
                    detected_language = seg_result.language
                    detected_lang_prob = seg_result.language_probability

                # Offset segment timestamps to global audio timeline.
                # Clamp FIRST: the engine timed these against `segment_audio`, and a
                # whisper-family engine reports its padded 30 s window as the end of
                # the last segment. Offsetting that unclamped is what produced
                # `t1 = t0 + 30 s` on every batch row (segment 2 of an 11.7 s clip
                # claimed 5.075 → 35.075 s).
                _clamp_segment_times(seg_result.segments, len(segment_audio) / sample_rate)
                time_offset = seg.start_time
                for s in seg_result.segments:
                    if isinstance(s, dict):
                        s["start"] = s.get("start", 0.0) + time_offset
                        s["end"] = s.get("end", 0.0) + time_offset
                        seg_segments.append(s)

                for wt in seg_result.word_timestamps:
                    if isinstance(wt, dict):
                        wt["start"] = (
                            cast(float, wt.get("start", wt.get("start_time", 0.0))) + time_offset
                        )
                        wt["end"] = (
                            cast(float, wt.get("end", wt.get("end_time", 0.0))) + time_offset
                        )
                        wt["start_time"] = wt["start"]
                        wt["end_time"] = wt["end"]
                        seg_word_ts.append(wt)

                # Emit chunk callback
                if chunk_callback:
                    chunk_result = ChunkTranscriptionResult(
                        chunk_index=global_chunk_idx,
                        text=chunk_text,
                        start_time=seg.start_time,
                        end_time=seg.end_time,
                        is_final=True,
                        word_timestamps=seg_result.word_timestamps,
                        vad_segment_index=idx,
                    )
                    await _inline_diarize_chunk(chunk_result, segment_audio)
                    await chunk_callback(chunk_result)
                global_chunk_idx += 1

            # ---- Merge per-segment results ----
            seg_elapsed = time.time() - seg_start_time
            seg_merged_text = " ".join(seg_text_parts)

            segment_latencies.append(
                {
                    "segment_index": idx,
                    "start_time": round(seg.start_time, 4),
                    "end_time": round(seg.end_time, 4),
                    "duration_s": round(seg.duration, 4),
                    "inference_time_s": round(seg_elapsed, 4),
                    "sub_chunks": max(
                        1, global_chunk_idx - (global_chunk_idx - len(seg_text_parts))
                    ),
                }
            )

            # Per-segment result for metadata
            per_segment_results.append(
                {
                    "segment_index": idx,
                    "start_time": round(seg.start_time, 4),
                    "end_time": round(seg.end_time, 4),
                    "text": seg_merged_text,
                    "chunks": len(seg_text_parts),
                }
            )

            if seg_merged_text:
                all_text_parts.append(seg_merged_text)
                # Carry forward last N words for next segment's prompt
                words = seg_merged_text.strip().split()
                previous_segment_text = (
                    " ".join(words[-carry_max_words:]) if carry_max_words > 0 else ""
                )
            all_segments.extend(seg_segments)
            all_word_timestamps.extend(seg_word_ts)

            # Language detection is captured in the short-segment path
            # and from sub-chunk results (language comes from _run_inference)

            if progress_callback:
                progress_callback((idx + 1) / total)

        merged_text = " ".join(all_text_parts)

        result = RawTranscription(
            text=merged_text,
            language=detected_language,
            language_probability=detected_lang_prob,
            segments=all_segments,
            word_timestamps=all_word_timestamps,
        )

        # Stash per-segment latencies and results for timing/metadata
        result.model_output = {
            "segment_latencies": segment_latencies,
            "per_segment_results": per_segment_results,
            "inline_diarized_segments": inline_diar_segments,
            "inline_new_speakers": inline_new_speakers,
        }

        logger.info(
            "[%s] Per-segment ASR: %d/%d segments transcribed, %d chars, %d total chunks",
            job_id,
            len(segment_latencies),
            len(speech_segments),
            len(merged_text),
            global_chunk_idx,
        )

        return result

    async def _run_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        chunk_callback: Callable[[ChunkTranscriptionResult], Awaitable[None]] | None = None,
        first_word_hook: Callable[[], None] | None = None,
        prompt: str | None = None,
        initial_prompt: str | None = None,
        tenant_id: str | None = None,
    ) -> RawTranscription:
        """Run ASR model inference.

        Dispatch is registry-driven (same table as the streaming
        path): the engine adapter is resolved from the processor registry by
        ``AiModelFormat``, so adding an engine registers one spec + one
        adapter instead of editing this chain. For engines that support
        sliding-window chunking (Optimum ONNX), *chunk_callback* and
        *first_word_hook* are forwarded so that callers receive near-real-time
        partial results.
        """
        from ..processors.asr_engines import resolve_asr_engine

        try:
            engine = resolve_asr_engine(model.format)
        except LookupError:
            raise TranscriptionError(f"Unsupported model format: {model.format}") from None

        result: RawTranscription = await engine.run_batch(
            self,
            samples,
            sample_rate,
            model,
            config,
            progress_callback,
            chunk_callback=chunk_callback,
            first_word_hook=first_word_hook,
            prompt=prompt,
            initial_prompt=initial_prompt,
            tenant_id=tenant_id,
        )
        return result

    async def _run_azure_speech_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
    ) -> RawTranscription:
        """Run inference via Azure Cognitive Services Speech API.

        The Azure SDK's ``ConversationTranscriber`` is synchronous and
        thread-blocking, so the heavy work runs inside
        ``asyncio.to_thread`` to avoid stalling the event loop.

        Args:
            samples: Audio as float32 numpy array (normalised to [-1, 1]).
            sample_rate: Sample rate of *samples*.
            model: ``LoadedModel`` whose ``.model`` is a ``SpeechConfig``.
            config: ``InferenceConfig`` from the pipeline spec.
            progress_callback: Optional progress reporter (0.0 – 1.0).

        Returns:
            ``RawTranscription`` with text, language, word timestamps and
            sentence-level segments.

        Raises:
            CloudASRAuthError: Invalid credentials.
            CloudASRQuotaError: Rate-limited / quota exceeded.
            CloudASRTranscriptionError: Any other Azure error.
        """
        speech_config: SpeechConfig = model.model
        code_switching = getattr(config, "code_switching", False)

        # Resolve language from pipeline config
        language = normalize_language_for_azure(getattr(config, "language", None))

        # Run the synchronous Azure transcription in a background thread
        # so we don't block the asyncio event loop.
        result = await asyncio.to_thread(
            self._azure_transcribe_sync,
            speech_config,
            samples,
            sample_rate,
            language,
            code_switching,
        )

        if progress_callback:
            progress_callback(1.0)

        return result

    # ------------------------------------------------------------------
    # Azure helpers (synchronous — called via asyncio.to_thread)
    # ------------------------------------------------------------------

    @staticmethod
    def _azure_transcribe_sync(
        speech_config: Any,
        samples: np.ndarray,
        sample_rate: int,
        language: str,
        code_switching: bool = False,
    ) -> RawTranscription:
        """Synchronous Azure conversation transcription.

        Converts numpy audio to a temporary WAV file, feeds it to the
        Azure ``ConversationTranscriber``, and collects results until
        the session ends.

        When *code_switching* is ``True``, an
        ``AutoDetectSourceLanguageConfig`` is used so Azure can detect
        and switch between languages within the same audio.
        """
        # ---- Convert float32 numpy → in-memory 16-bit PCM WAV -----
        pcm_int16 = (samples * 32767).clip(-32768, 32767).astype(np.int16)
        wav_buffer = io.BytesIO()
        with wave.open(wav_buffer, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)  # 16-bit
            wf.setframerate(sample_rate)
            wf.writeframes(pcm_int16.tobytes())
        wav_buffer.seek(0)
        wav_bytes = wav_buffer.read()
        # TASK-959 §4.2 — the ConversationTranscriber talks over the SDK's own
        # socket, so the WAV we hand it and the result JSON it emits are
        # application-level PROXIES for the wire, labelled `app` on the row.
        # A list, not a `nonlocal`: the callbacks below fire on SDK threads.
        response_json_bytes = [0]

        # ---- Write WAV to a temp file (Azure SDK requires a path) ---
        tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        tmp.write(wav_bytes)
        tmp.flush()
        tmp.close()

        try:
            # ---- Configure Azure transcriber -----------------------
            speech_config.request_word_level_timestamps()
            speech_config.enable_dictation()

            azure_audio_config = audio.AudioConfig(filename=tmp.name)

            auto_detect_config = None
            if code_switching:
                # Use Azure's auto-detect language feature for code-switching.
                # This allows the transcriber to detect and switch between
                # multiple languages within the same audio stream.
                from azure.cognitiveservices.speech import (
                    AutoDetectSourceLanguageConfig,
                )

                auto_detect_config = AutoDetectSourceLanguageConfig()
                logger.info("Azure code-switching: using AutoDetectSourceLanguageConfig")
            else:
                speech_config.speech_recognition_language = language

            transcriber = transcription.ConversationTranscriber(
                speech_config=speech_config,
                audio_config=azure_audio_config,
                auto_detect_source_language_config=auto_detect_config,
            )

            # ---- Collect results via callbacks ---------------------
            segments: list[dict[str, Any]] = []
            word_timestamps: list[dict[str, Any]] = []
            recognition_done = threading.Event()
            error_holder: list[str] = []

            def _on_transcribed(evt: Any) -> None:
                payload = getattr(evt.result, "json", None)
                if isinstance(payload, str):
                    response_json_bytes[0] += len(payload)
                if evt.result.reason == ResultReason.RecognizedSpeech and evt.result.text.strip():
                    offset_ms = getattr(evt.result, "offset", 0) / 10_000  # ticks → ms
                    duration_ms = getattr(evt.result, "duration", 0) / 10_000

                    seg: dict[str, Any] = {
                        "text": evt.result.text,
                        "start": offset_ms / 1000.0,
                        "end": (offset_ms + duration_ms) / 1000.0,
                        "speaker_id": getattr(evt.result, "speaker_id", None),
                        "confidence": None,
                    }

                    # Try to extract NBest confidence from JSON payload
                    try:
                        if hasattr(evt.result, "json") and evt.result.json:
                            parsed = json.loads(evt.result.json)
                            nbest = parsed.get("NBest", [])
                            if nbest:
                                seg["confidence"] = nbest[0].get("Confidence")
                                # Extract word-level timestamps from NBest
                                for w in nbest[0].get("Words", []):
                                    word_timestamps.append(
                                        {
                                            "text": w.get("Word", ""),
                                            "word": w.get("Word", ""),
                                            "start": w.get("Offset", 0) / 10_000_000,
                                            "end": (w.get("Offset", 0) + w.get("Duration", 0))
                                            / 10_000_000,
                                            "start_time": w.get("Offset", 0) / 10_000_000,
                                            "end_time": (w.get("Offset", 0) + w.get("Duration", 0))
                                            / 10_000_000,
                                            "confidence": w.get("Confidence", 1.0),
                                        }
                                    )
                    except Exception:
                        pass

                    segments.append(seg)

            def _on_session_stopped(evt: Any) -> None:
                recognition_done.set()

            def _on_canceled(evt: Any) -> None:
                if evt.reason == CancellationReason.Error:
                    error_holder.append(
                        f"Azure transcription error: {getattr(evt, 'error_details', 'unknown')}"
                    )
                recognition_done.set()

            transcriber.transcribed.connect(_on_transcribed)
            transcriber.session_stopped.connect(_on_session_stopped)
            transcriber.canceled.connect(_on_canceled)

            # ---- Run transcription --------------------------------
            logger.info(
                "Starting Azure conversation transcription (language=%s, code_switching=%s)",
                language,
                code_switching,
            )
            transcriber.start_transcribing_async()

            # Wait with a generous timeout (30 min for very long files)
            if not recognition_done.wait(timeout=1800):
                transcriber.stop_transcribing_async()
                raise CloudASRTranscriptionError("Azure transcription timed out after 30 minutes")

            transcriber.stop_transcribing_async()

            # ---- Handle errors ------------------------------------
            if error_holder:
                err_msg = error_holder[0]
                if "401" in err_msg or "Unauthorized" in err_msg:
                    raise CloudASRAuthError(err_msg)
                if "429" in err_msg or "throttl" in err_msg.lower():
                    raise CloudASRQuotaError(err_msg)
                raise CloudASRTranscriptionError(err_msg)

            # ---- Build result -------------------------------------
            full_text = " ".join(s["text"] for s in segments if s["text"].strip())

            # Compute average confidence
            confidences = [s["confidence"] for s in segments if s["confidence"] is not None]
            avg_confidence = sum(confidences) / len(confidences) if confidences else None

            return RawTranscription(
                text=full_text,
                language=language,
                language_probability=avg_confidence,
                segments=segments,
                word_timestamps=word_timestamps,
                request_bytes=len(wav_bytes),
                response_bytes=response_json_bytes[0],
                byte_source=BYTE_SOURCE_APP,
            )

        finally:
            os.unlink(tmp.name)

    async def _run_sarvam_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
    ) -> RawTranscription:
        """Run whole-audio inference via Sarvam: sync REST for short audio, the async
        batch job for long audio (BUG-058, OD-1).

        ``model.model`` is a ``CloudRestConfig`` (from ``SarvamLoader``). The cutoff is
        the ASR row's ``maxDecodeWindowSec`` (``config.max_decode_window_sec``, OD-2):
        audio up to it uses the synchronous ``/speech-to-text`` call, which the vendor
        caps; anything longer — or any audio when the row declares no window — goes
        through the batch job, bounded by what is LEFT of the job's
        ``transcription_timeout_seconds`` budget less ``DEADLINE_MARGIN_S``.
        Errors are already mapped to the ``CloudASR*`` taxonomy by both helpers.
        """
        from ..streaming import sarvam_asr
        from . import sarvam_batch
        from .workers import job_context  # lazy: workers -> transcribe_file -> this module

        language = getattr(config, "language", None)
        window = getattr(config, "max_decode_window_sec", None)
        duration = len(samples) / float(sample_rate)
        use_sync = isinstance(window, (int, float)) and window > 0 and duration <= window
        if use_sync:
            result = await with_inference_retry(
                lambda: sarvam_asr.sarvam_recognize_utterance(
                    model.model, samples, sample_rate, language
                ),
                getattr(config, "retry_batch", None),
            )
        else:
            result = await sarvam_batch.sarvam_batch_transcribe(
                model.model,
                samples,
                sample_rate,
                language,
                # What is LEFT of the job's Dramatiq budget (it also covers download, VAD and
                # diarization), less a margin, so this fires before `TimeLimit` does.
                deadline_s=job_context.job_time_remaining(
                    float(get_settings().transcription_timeout_seconds)
                )
                - _model_seconds(
                    config, "batch_deadline_margin_sec", sarvam_batch.DEADLINE_MARGIN_S
                ),
                # BUG-058 OD-3 — the model's own cadence, clamped to the contract bounds; the
                # named constants apply only when the model declares nothing.
                poll_initial_s=_model_seconds(
                    config, "batch_poll_interval_sec", sarvam_batch.POLL_INITIAL_S
                ),
                poll_max_s=_model_seconds(
                    config, "batch_poll_max_interval_sec", sarvam_batch.POLL_MAX_S
                ),
            )
        if progress_callback:
            progress_callback(1.0)
        return RawTranscription(
            text=result.get("text", ""),
            # The REQUESTED tag on both paths: downstream compares it (`ml`, `ml-en`), and the
            # vendor's `language_code` (`ml-IN`) has no field of its own on this contract.
            language=language,
            segments=result.get("segments", []),
            word_timestamps=result.get("word_timestamps", []),
            # TASK-959 §4.2 — the adapter measured the real request/response; carry
            # them up so the completion callback can report them per job.
            request_bytes=result.get("request_bytes"),
            response_bytes=result.get("response_bytes"),
            byte_source=result.get("byte_source"),
        )

    async def _run_openai_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
    ) -> RawTranscription:
        """Run whole-audio inference via the OpenAI speech-to-text REST API.

        ``model.model`` is a ``CloudRestConfig`` (from ``OpenAILoader``).
        """
        from ..streaming.openai_asr import openai_recognize_utterance

        language = getattr(config, "language", None)
        result = await with_inference_retry(
            lambda: openai_recognize_utterance(model.model, samples, sample_rate, language),
            getattr(config, "retry_batch", None),
        )
        if progress_callback:
            progress_callback(1.0)
        return RawTranscription(
            text=result.get("text", ""),
            language=language,
            word_timestamps=result.get("word_timestamps", []),
            # TASK-959 §4.2 — see `_run_sarvam_inference`.
            request_bytes=result.get("request_bytes"),
            response_bytes=result.get("response_bytes"),
            byte_source=result.get("byte_source"),
        )

    async def _run_vllm_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        *,
        initial_prompt: str | None = None,
        tenant_id: str | None = None,
    ) -> RawTranscription:
        """Whole-file inference on the in-cluster `vllm` service (TASK-1021).

        ``model.model`` is the ``VllmAsrConfig`` from ``VllmLoader``. The file is cut
        with the whisper.cpp segmenter into ≤ 30 s windows (the model's
        ``maxDecodeWindowSec`` when shorter), decoded concurrently under the client's
        per-``base_url`` semaphore, and reassembled in audio order with each window's
        offset on its segment. Only the agent's ``initial_prompt`` is sent — never
        prior-window text (TASK-994).

        ``tenant_id`` is the JOB's, threaded from ``transcribe`` through ``run_batch``;
        a job without one is refused rather than sent without ``X-Tenant-Id``. The
        request id rides the bound job context (``outbound_context_headers``).
        """
        from ..streaming.vllm_asr import spec_temperature, vllm_recognize_windows

        if not isinstance(tenant_id, str) or not tenant_id:
            raise TranscriptionError(
                "vllm batch transcription needs the job tenant (X-Tenant-Id is mandatory)"
            )
        language = getattr(config, "language", None)
        if not isinstance(language, str) or not language:
            raise TranscriptionError(
                "vllm batch transcription needs a pinned language: the route requires "
                "the Whisper language token and cannot auto-detect"
            )
        result = await vllm_recognize_windows(
            model.model,
            samples,
            sample_rate,
            window_s=getattr(config, "max_decode_window_sec", None),
            language=language,
            prompt=initial_prompt,
            tenant_id=tenant_id,
            request_id=None,
            # An unfilled CHANGE_ME is no token at all (hope_env.placeholders).
            service_token=real_secret(get_settings().internal_access_token),
            retry=getattr(config, "retry_batch", None),
            decode_kind="batch",  # TASK-1176: batch windows are not counted as live finals
            temperature=spec_temperature(config),  # TASK-1176 F-1: the agent's, else 0
        )
        if progress_callback:
            progress_callback(1.0)
        # TASK-1188 P3-OD-1/2 — the pool's wire bytes, and its own measured decode time as the
        # GPU figure (the vLLM pools run on GPUs; this service's wall clock stays its CPU).
        engine_ms = result.get("engine_ms")
        return RawTranscription(
            text=result["text"],
            language=result.get("language") or language,
            word_timestamps=[],
            segments=result["segments"],
            request_bytes=result.get("request_bytes"),
            response_bytes=result.get("response_bytes"),
            byte_source=result.get("byte_source"),
            engine_ms=engine_ms,
            engine_device=DEVICE_CUDA if engine_ms is not None else None,
        )

    async def _run_openai_compatible_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        *,
        initial_prompt: str | None = None,
    ) -> RawTranscription:
        """Whole-file inference on a tenant's OpenAI-compatible server (TASK-1150).

        ``model.model`` is the ``OpenAICompatibleAsrConfig`` from ``OpenAICompatibleLoader``.
        The file is cut with the whisper.cpp segmenter into <= 30 s windows (the model's
        ``maxDecodeWindowSec`` when shorter), decoded concurrently under the connection's
        slot, and reassembled in audio order with each window's offset on its segment. Only
        the agent's ``initial_prompt`` is sent — never prior-window text (TASK-994), and never
        the job's tenant id or the service token (AC-16).
        """
        from ..streaming.openai_compatible_asr import openai_compatible_recognize_windows

        language = getattr(config, "language", None)
        result = await openai_compatible_recognize_windows(
            model.model,
            samples,
            sample_rate,
            window_s=getattr(config, "max_decode_window_sec", None),
            language=language if isinstance(language, str) and language else None,
            prompt=initial_prompt,
            retry=getattr(config, "retry_batch", None),
        )
        if progress_callback:
            progress_callback(1.0)
        return RawTranscription(
            text=result["text"],
            language=result.get("language") or language,
            word_timestamps=[],
            segments=result["segments"],
            # TASK-959 §4.2 — bytes counted off the answered requests only.
            request_bytes=result.get("request_bytes"),
            response_bytes=result.get("response_bytes"),
            byte_source=result.get("byte_source"),
        )

    async def _run_transformers_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        prompt: str | None = None,
        initial_prompt: str | None = None,
    ) -> RawTranscription:
        """Run inference using Transformers/HuggingFace model."""
        import torch

        if isinstance(model.extra, dict) and model.extra.get("multimodal_lm") is True:
            return await self._run_multimodal_lm_inference(
                samples,
                sample_rate,
                model,
                config,
                progress_callback,
                prompt=initial_prompt,
            )

        asr_model = model.model
        processor = model.processor or model.feature_extractor

        if processor is None:
            raise TranscriptionError("Model processor not available")

        code_switching = getattr(config, "code_switching", False)
        lang = getattr(config, "language", None)

        # Prepare input
        inputs = self._prepare_asr_inputs(
            processor,
            samples,
            sample_rate,
            language=lang,
            code_switching=code_switching,
            return_attention_mask=True,
        )

        # Move to device
        device = model.device
        model_dtype = getattr(asr_model, "dtype", torch.float32)

        # Safety: fp16 / bf16 causes crashes on CPU (dtype mismatch) and
        # on MPS (out-of-range integral conversion in Whisper's generate()).
        # Force float32 for stable autoregressive decoding on non-CUDA.
        # The cast is done IN-PLACE on the LoadedModel so subsequent
        # requests use the already-converted model (no repeated 6 GB copies).
        needs_fp32 = model_dtype in (torch.float16, torch.bfloat16) and str(device) in (
            "cpu",
            "mps",
        )
        if needs_fp32:
            logger.warning(
                "Model dtype %s on %s is unsafe for generation — "
                "casting model to float32 for stable inference.",
                model_dtype,
                device,
            )
            asr_model = asr_model.float()  # cast all parameters to float32
            model.model = asr_model  # persist in LoadedModel so cache is updated
            model_dtype = torch.float32

        moved_inputs: dict[str, Any] = {}
        for k, v in inputs.items():
            if not isinstance(v, torch.Tensor):
                moved_inputs[k] = v
                continue
            if v.is_floating_point():
                moved_inputs[k] = v.to(device=device, dtype=model_dtype)
            else:
                moved_inputs[k] = v.to(device=device)
        inputs = moved_inputs

        outputs = None

        # Generate
        with torch.no_grad():
            # Check if model supports generate (Whisper, Seq2Seq)
            if hasattr(asr_model, "generate"):
                # Shared decode-kwargs builder (was one of three
                # hand-kept copies; semantics locked by
                # tests/unit/test_batch_inference_kwargs.py).
                generate_kwargs = build_whisper_generate_kwargs(
                    config,
                    task="transcribe",
                    return_timestamps=True,
                    language=lang,
                )

                generate_kwargs = {k: v for k, v in generate_kwargs.items() if v is not None}

                # Inject prompt_ids for Whisper conditioning
                if prompt and hasattr(processor, "get_prompt_ids"):
                    try:
                        prompt_ids = processor.get_prompt_ids(prompt, return_tensors="pt")
                        generate_kwargs["prompt_ids"] = prompt_ids.to(device)
                    except Exception:
                        logger.debug(
                            "Failed to encode prompt_ids for transformers inference",
                            exc_info=True,
                        )

                outputs = asr_model.generate(
                    **inputs,
                    **generate_kwargs,
                )

                # Decode
                transcription = self._decode_whisper_text(processor, outputs)
                english_text: str | None = None
                if code_switching:
                    english_text = self._generate_english_translation(
                        asr_model,
                        processor,
                        inputs,
                        generate_kwargs,
                    )

                # Extract word timestamps
                word_timestamps: list[dict[str, Any]] = []
                try:
                    decoded = processor.decode(
                        outputs[0],
                        skip_special_tokens=False,
                        output_offsets=True,
                    )
                    word_timestamps = self._normalize_whisper_offsets(
                        decoded.get("offsets", []),
                    )
                except Exception:
                    pass

                duration_seconds = len(samples) / sample_rate
                segments = self._build_single_segment(
                    transcription,
                    0.0,
                    duration_seconds,
                    english_text=english_text,
                )

            else:
                # CTC model (Wav2Vec2)
                logits = asr_model(**inputs).logits
                predicted_ids = torch.argmax(logits, dim=-1)
                transcription = processor.batch_decode(predicted_ids)[0]
                word_timestamps = []
                segments = self._build_single_segment(
                    transcription,
                    0.0,
                    len(samples) / sample_rate,
                )

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=transcription,
            segments=segments,
            word_timestamps=word_timestamps,
            model_output=outputs if torch.is_tensor(outputs) else None,
        )

    async def _run_multimodal_lm_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        prompt: str | None = None,
    ) -> RawTranscription:
        """Run inference using a multimodal LLM with audio understanding (Gemma 4, etc.)"""
        import torch

        from ..models.multimodal import (
            CONTEXT_WORDS,
            MAX_AUDIO_S,
            compute_max_new_tokens,
            prepare_chat_inputs,
        )

        if len(samples) == 0:
            return RawTranscription(text="", segments=[], word_timestamps=[])

        lm_model = model.model
        processor = model.processor
        if processor is None:
            raise RuntimeError(
                f"Multimodal LM {model.model_slug} requires a processor "
                "with apply_chat_template support, but processor is None."
            )

        system_text = prompt

        chunk_size = MAX_AUDIO_S * sample_rate
        chunks = [samples[i : i + chunk_size] for i in range(0, len(samples), chunk_size)]
        total_chunks = len(chunks)

        all_texts: list[str] = []
        carry_text = ""

        for chunk_idx, chunk_array in enumerate(chunks):
            if system_text:
                combined = system_text + (f"\nPrevious context: {carry_text}" if carry_text else "")
            elif carry_text:
                combined = f"Previous context: {carry_text}"
            else:
                combined = None

            content: list[dict[str, Any]] = []
            if combined:
                content.append({"type": "text", "text": combined})
            content.append({"type": "audio", "audio": chunk_array, "sample_rate": sample_rate})

            messages = [{"role": "user", "content": content}]

            def _sync_generate(msgs: Any = messages, chunk: Any = chunk_array) -> str:
                inputs = prepare_chat_inputs(
                    processor,
                    msgs,
                    lm_model.device,
                    dtype=lm_model.dtype,
                )

                duration_s = len(chunk) / sample_rate
                max_new_tokens = compute_max_new_tokens(duration_s)

                with torch.no_grad():
                    outputs = lm_model.generate(**inputs, max_new_tokens=max_new_tokens)

                generated = outputs[0, inputs["input_ids"].shape[-1] :]
                text: str = processor.decode(generated, skip_special_tokens=True).strip()
                return text

            text = await asyncio.to_thread(_sync_generate)

            all_texts.append(text)
            carry_text = " ".join(text.split()[-CONTEXT_WORDS:])

            if progress_callback:
                progress_callback((chunk_idx + 1) / total_chunks)

        merged = " ".join(t for t in all_texts if t)
        merged = " ".join(merged.split())  # collapse whitespace

        duration_seconds = len(samples) / sample_rate
        segments = [{"start": 0.0, "end": duration_seconds, "text": merged}] if merged else []

        return RawTranscription(
            text=merged,
            segments=segments,
            word_timestamps=[],
        )

    async def _run_onnx_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
    ) -> RawTranscription:
        """Run inference using standard ONNX Runtime (for raw ONNX sessions)."""
        session = model.model

        # Get input/output names
        input_name = session.get_inputs()[0].name
        output_name = session.get_outputs()[0].name

        # Prepare input (may need preprocessing based on model)
        input_data = samples.reshape(1, -1).astype(np.float32)

        # Run inference
        outputs = session.run([output_name], {input_name: input_data})

        # Decode output (implementation depends on model)
        # This is a simplified version
        transcription = str(outputs[0])

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(text=transcription)

    async def _run_optimum_onnx_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        chunk_callback: Callable[[ChunkTranscriptionResult], Awaitable[None]] | None = None,
        first_word_hook: Callable[[], None] | None = None,
        prompt: str | None = None,
    ) -> RawTranscription:
        """Run inference using Optimum ONNX with manual sliding-window chunking.

        Whisper's feature extractor truncates audio to its 30-second
        context window.  For audio longer than ``chunk_length_s`` (default
        30 s) this method splits the waveform into overlapping chunks,
        transcribes each via ``generate()``, and merges results with
        correct global timestamps.

        Adjacent chunk texts are de-duplicated to eliminate repeated
        words caused by the stride overlap.

        For short audio (<= chunk_length_s) a single ``generate()`` call
        is used.

        Args:
            samples: Audio waveform as float32 numpy array.
            sample_rate: Sample rate of *samples*.
            model: Optimum ONNX ``LoadedModel`` (processor required).
            config: Inference configuration (carries ``language`` etc.).
            progress_callback: Optional progress reporter (0.0 – 1.0).
            chunk_callback: Optional callback for near-real-time partial
                results after each chunk.
            first_word_hook: Called once when first non-empty text is
                produced (for TTFW measurement).

        Returns:
            ``RawTranscription`` with text, word timestamps, and segments.
        """
        import torch

        onnx_model = model.model
        processor = model.processor

        if processor is None:
            raise TranscriptionError("Optimum ONNX model requires a processor")

        audio_duration_s = len(samples) / sample_rate
        chunk_length_s, stride_left, stride_right = _resolve_chunking(config)
        stride_s = stride_left + stride_right
        step_s = chunk_length_s - stride_s  # non-overlapping advance

        # Build generate kwargs (reused per chunk).
        # IMPORTANT: We pass return_timestamps=False to the generate() call.
        # Setting return_timestamps=True triggers Whisper's internal
        # sequential long-form decoding which is extremely slow (~20x).
        # Instead, timestamps are extracted via processor.decode(output_offsets=True)
        # which reads the timestamp tokens from the generated sequence.
        code_switching = getattr(config, "code_switching", False)
        lang = getattr(config, "language", None)

        # Shared decode-kwargs builder (was one of three
        # hand-kept copies). return_timestamps=False: Optimum decodes offsets
        # per chunk itself for speed.
        generate_kwargs = build_whisper_generate_kwargs(
            config,
            task="transcribe",
            return_timestamps=False,
            language=lang,
        )

        if lang is not None:
            if code_switching:
                logger.info(
                    "Code-switching enabled with pinned matrix language '%s'",
                    lang,
                )
        elif code_switching:
            logger.info("Code-switching enabled — language will be auto-detected per chunk")

        # Whisper initial_prompt conditioning (prompt_ids)
        if prompt:
            try:
                prompt_ids = processor.get_prompt_ids(prompt, return_tensors="pt")
                generate_kwargs["prompt_ids"] = prompt_ids
                logger.debug("Optimum ONNX: injected prompt_ids (%d tokens)", len(prompt_ids))
            except Exception:
                logger.warning("Optimum ONNX: failed to encode prompt_ids, skipping", exc_info=True)

        device = model.device

        # --- Short audio: single-pass -----------------------------------
        if audio_duration_s <= chunk_length_s:
            logger.info(
                "Running single-pass Optimum inference on %.1fs audio "
                "(language=%s, code_switching=%s)",
                audio_duration_s,
                lang,
                code_switching,
            )
            result = await self._optimum_single_pass(
                samples,
                sample_rate,
                onnx_model,
                processor,
                device,
                generate_kwargs,
                progress_callback,
                code_switching=code_switching,
                language=lang,
            )
            # Fire TTFW and chunk callback for single-pass
            if result.text.strip():
                if first_word_hook:
                    first_word_hook()
                if chunk_callback:
                    await chunk_callback(
                        ChunkTranscriptionResult(
                            chunk_index=0,
                            text=result.text.strip(),
                            start_time=0.0,
                            end_time=audio_duration_s,
                            is_final=True,
                            word_timestamps=result.word_timestamps,
                        )
                    )
            return result

        # --- Long audio: chunked path -----------------------------------
        chunk_samples = int(chunk_length_s * sample_rate)
        step_samples = int(step_s * sample_rate)
        num_chunks = max(1, int(np.ceil((len(samples) - chunk_samples) / step_samples)) + 1)

        logger.info(
            "Running chunked Optimum inference on %.1fs audio "
            "(%d chunks of %.0fs, stride=%.0fs, language=%s, code_switching=%s)",
            audio_duration_s,
            num_chunks,
            chunk_length_s,
            stride_s,
            lang,
            code_switching,
        )

        all_text_parts: list[str] = []
        all_word_timestamps: list[dict[str, Any]] = []
        all_segments: list[dict[str, Any]] = []
        chunk_idx = 0
        offset = 0
        previous_chunk_text = ""
        first_word_fired = False

        while offset < len(samples):
            chunk_start_s = offset / sample_rate
            end_sample = min(offset + chunk_samples, len(samples))
            chunk_audio = samples[offset:end_sample]

            # Skip chunks shorter than 0.5 s
            if len(chunk_audio) < sample_rate // 2:
                break

            # Process this chunk
            inputs = self._prepare_asr_inputs(
                processor,
                chunk_audio,
                sample_rate,
                language=lang,
                code_switching=code_switching,
            )
            if device != "cpu":
                inputs = {
                    k: v.to(device) if isinstance(v, torch.Tensor) else v for k, v in inputs.items()
                }

            with torch.no_grad():
                generated_ids = onnx_model.generate(
                    **inputs,
                    **generate_kwargs,
                )

            raw_chunk_text = self._decode_whisper_text(processor, generated_ids)
            chunk_english_text: str | None = None
            if code_switching and raw_chunk_text:
                chunk_english_text = self._generate_english_translation(
                    onnx_model,
                    processor,
                    inputs,
                    generate_kwargs,
                )

            # ---- Word timestamps via output_offsets ----
            chunk_word_timestamps: list[dict[str, Any]] = []
            chunk_end_s = min(
                chunk_start_s + len(chunk_audio) / sample_rate,
                audio_duration_s,
            )
            try:
                decoded = processor.decode(
                    generated_ids[0],
                    skip_special_tokens=False,
                    output_offsets=True,
                )
                raw_offsets = decoded.get("offsets", [])
                if raw_offsets:
                    chunk_word_timestamps = self._normalize_whisper_offsets(
                        raw_offsets,
                        time_offset=chunk_start_s,
                    )
            except Exception:
                pass  # Fall through to proportional estimation

            # De-duplicate overlap with previous chunk
            chunk_text = raw_chunk_text
            if chunk_text and previous_chunk_text:
                chunk_text = self._dedup_overlap(previous_chunk_text, chunk_text)

            # Accumulate results
            if chunk_text:
                # Fire TTFW hook on first non-empty chunk
                if not first_word_fired:
                    first_word_fired = True
                    if first_word_hook:
                        first_word_hook()

                all_text_parts.append(chunk_text)
                previous_chunk_text = raw_chunk_text  # use raw for dedup matching
                all_segments.append(
                    {
                        "text": chunk_text,
                        "start": chunk_start_s,
                        "end": chunk_end_s,
                    }
                )
                if chunk_english_text:
                    all_segments[-1]["english_text"] = chunk_english_text

                # Use offset-based timestamps if available, else proportional
                if chunk_word_timestamps:
                    all_word_timestamps.extend(chunk_word_timestamps)
                else:
                    words = chunk_text.split()
                    if words:
                        word_duration = (chunk_end_s - chunk_start_s) / len(words)
                        for wi, word in enumerate(words):
                            w_start = chunk_start_s + wi * word_duration
                            w_end = w_start + word_duration
                            all_word_timestamps.append(
                                {
                                    "word": word,
                                    "start": round(w_start, 3),
                                    "end": round(w_end, 3),
                                    "confidence": 1.0,
                                }
                            )

            next_offset = offset + step_samples
            next_end = min(next_offset + chunk_samples, len(samples))
            is_last_chunk = (
                next_offset >= len(samples) or (next_end - next_offset) < sample_rate // 2
            )

            # Emit chunk callback for near-real-time output
            if chunk_callback:
                await chunk_callback(
                    ChunkTranscriptionResult(
                        chunk_index=chunk_idx,
                        text=chunk_text,
                        start_time=chunk_start_s,
                        end_time=chunk_end_s,
                        is_final=is_last_chunk,
                        word_timestamps=chunk_word_timestamps or [],
                    )
                )

            chunk_idx += 1
            if progress_callback:
                progress_callback(min(chunk_idx / num_chunks, 1.0))

            offset += step_samples

        merged_text = " ".join(all_text_parts)

        logger.info(
            "Chunked Optimum inference: %d chunks (%.0fs each, %.0fs stride), "
            "%d chars, %d word timestamps, %d segments",
            chunk_idx,
            chunk_length_s,
            stride_s,
            len(merged_text),
            len(all_word_timestamps),
            len(all_segments),
        )

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=merged_text,
            word_timestamps=all_word_timestamps,
            segments=all_segments,
        )

    async def _optimum_single_pass(
        self,
        samples: np.ndarray,
        sample_rate: int,
        onnx_model: Any,
        processor: Any,
        device: str,
        generate_kwargs: dict[str, Any],
        progress_callback: Callable[[float], None] | None = None,
        code_switching: bool = False,
        language: str | None = None,
    ) -> RawTranscription:
        """Single-pass Optimum inference for short audio (<= chunk_length_s)."""
        import torch

        inputs = self._prepare_asr_inputs(
            processor,
            samples,
            sample_rate,
            language=language,
            code_switching=code_switching,
        )
        if device != "cpu":
            inputs = {
                k: v.to(device) if isinstance(v, torch.Tensor) else v for k, v in inputs.items()
            }

        with torch.no_grad():
            generated_ids = onnx_model.generate(**inputs, **generate_kwargs)

        full_text = self._decode_whisper_text(processor, generated_ids)
        english_text: str | None = None
        if code_switching and full_text:
            english_text = self._generate_english_translation(
                onnx_model,
                processor,
                inputs,
                generate_kwargs,
            )

        audio_duration_s = len(samples) / sample_rate

        # Try to get actual word timestamps via output_offsets first,
        # then fall back to proportional distribution.
        word_timestamps: list[dict[str, Any]] = []
        try:
            decoded = processor.decode(
                generated_ids[0],
                skip_special_tokens=False,
                output_offsets=True,
            )
            raw_offsets = decoded.get("offsets", [])
            if raw_offsets:
                word_timestamps = self._normalize_whisper_offsets(raw_offsets)
        except Exception:
            pass

        if not word_timestamps:
            # Proportional fallback
            words = full_text.split()
            if words:
                word_dur = audio_duration_s / len(words)
                for wi, word in enumerate(words):
                    w_start = wi * word_dur
                    w_end = w_start + word_dur
                    word_timestamps.append(
                        {
                            "word": word,
                            "start": round(w_start, 3),
                            "end": round(w_end, 3),
                            "confidence": 1.0,
                        }
                    )

        segments: list[dict[str, Any]] = []
        if full_text:
            segments.append(
                {
                    "text": full_text,
                    "start": 0.0,
                    "end": audio_duration_s,
                }
            )
            if english_text:
                segments[0]["english_text"] = english_text

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=full_text,
            word_timestamps=word_timestamps,
            segments=segments,
        )

    async def _run_nemo_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
    ) -> RawTranscription:
        """Run inference using a NeMo ASR model"""
        import asyncio

        from stt.models.nemo_adapter import NemoAsrAdapter

        if getattr(config, "code_switching", False):
            logger.warning(
                "Code-switching was requested but NeMo Parakeet models do "
                "not support multilingual code-switching. The setting will "
                "be ignored for this inference."
            )

        if getattr(config, "initial_prompt", None):
            logger.warning(
                "initial_prompt was set on a NeMo (Parakeet) pipeline; "
                "Parakeet does not accept text conditioning. Ignoring."
            )

        adapter = NemoAsrAdapter(model, config)

        result = await asyncio.to_thread(adapter, samples, sample_rate, prompt=None)

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=result.get("text", ""),
            language=result.get("language"),
            word_timestamps=result.get("word_timestamps", []),
            segments=result.get("segments", []),
        )

    async def _run_faster_whisper_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        initial_prompt: str | None = None,
    ) -> RawTranscription:
        """Run inference via faster-whisper (CTranslate2).

        Batch parity: the engine was streaming-only, so batch jobs on
        FASTER_WHISPER pipelines hard-failed with "Unsupported model
        format". Reuses the streaming adapter (true word-level timestamps +
        probabilities).
        """
        import asyncio

        from stt.streaming.faster_whisper_asr import FasterWhisperAsrAdapter

        adapter = FasterWhisperAsrAdapter(
            model,
            config,
            batch_size=getattr(config, "batch_size", None),
        )

        result = await asyncio.to_thread(adapter, samples, sample_rate, prompt=initial_prompt)

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=result.get("text", ""),
            language=result.get("language"),
            word_timestamps=result.get("word_timestamps", []),
            segments=result.get("segments", []),
        )

    async def _run_parakeet_cpp_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
    ) -> RawTranscription:
        """Run inference via parakeet.cpp (ggml)."""
        import asyncio

        from stt.streaming.parakeet_cpp_asr import ParakeetCppAsrAdapter

        if getattr(config, "initial_prompt", None):
            logger.warning(
                "initial_prompt was set on a parakeet.cpp pipeline; "
                "RNNT models do not accept text conditioning. Ignoring."
            )

        adapter = ParakeetCppAsrAdapter(model, config)
        result = await asyncio.to_thread(adapter, samples, sample_rate)

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=result.get("text", ""),
            language=result.get("language"),
            word_timestamps=result.get("word_timestamps", []),
            segments=result.get("segments", []),
        )

    async def _run_whisper_cpp_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
        *,
        prompt: str | None = None,
    ) -> RawTranscription:
        """Run inference via whisper.cpp (ggml, pywhispercpp)."""
        import asyncio

        from stt.streaming.whisper_cpp_asr import WhisperCppAsrAdapter

        adapter = WhisperCppAsrAdapter(model, config)
        result = await asyncio.to_thread(adapter, samples, sample_rate, prompt=prompt)

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=result.get("text", ""),
            language=result.get("language"),
            word_timestamps=result.get("word_timestamps", []),
            segments=result.get("segments", []),
        )

    async def _run_azure_foundry_inference(
        self,
        samples: np.ndarray,
        sample_rate: int,
        model: LoadedModel,
        config: Any,
        progress_callback: Callable[[float], None] | None = None,
    ) -> RawTranscription:
        """Run inference via the Azure AI Foundry LLM Speech API
        (MAI-Transcribe) — preview, batch-only.

        REST ``POST {endpoint}/speechtotext/transcriptions:transcribe`` with
        multipart WAV + an ``enhancedMode`` definition selecting the MAI
        model. 401 → CloudASRAuthError, 429 → CloudASRQuotaError (both on the
        existing retry taxonomy).
        """
        import io
        import json as _json

        import httpx
        import soundfile as sf

        from ..core.exceptions import (
            CloudASRAuthError,
            CloudASRQuotaError,
            CloudASRTranscriptionError,
        )

        conn = model.model or {}
        endpoint = conn.get("endpoint", "")
        api_key = conn.get("api_key", "")
        mai_model = conn.get("model", "mai-transcribe-1.5")

        wav_buf = io.BytesIO()
        sf.write(wav_buf, samples, sample_rate, format="WAV", subtype="PCM_16")
        wav_buf.seek(0)
        # TASK-959 §4.2 — measured BEFORE httpx consumes the buffer; afterwards
        # `getbuffer()` still reports the full length, but reading it back would
        # depend on the stream position the client left behind.
        request_bytes = wav_buf.getbuffer().nbytes

        definition: dict[str, Any] = {
            "enhancedMode": {"enabled": True, "model": mai_model},
        }
        lang = getattr(config, "language", None)
        if lang:
            definition["locales"] = [normalize_language_for_azure(lang)]

        url = f"{endpoint}/speechtotext/transcriptions:transcribe"
        try:
            # TASK-1150 — a tenant-funded connection passes the egress guard (C-4).
            async with tenant_egress.cloud_http_client(conn, 300.0) as client:
                with tenant_egress.egress_refusals("azure-foundry"):
                    response = await client.post(
                        url,
                        params={"api-version": "2025-10-15"},
                        headers={"Ocp-Apim-Subscription-Key": api_key},
                        files={"audio": ("audio.wav", wav_buf, "audio/wav")},
                        data={"definition": _json.dumps(definition)},
                    )
        except httpx.HTTPError as exc:
            raise CloudASRTranscriptionError(f"Azure Foundry request failed: {exc}") from exc

        if response.status_code == 401:
            raise CloudASRAuthError("Azure Foundry authentication failed (401)")
        if response.status_code == 429:
            raise CloudASRQuotaError("Azure Foundry quota exceeded (429)")
        if response.status_code >= 400:
            raise CloudASRTranscriptionError(
                f"Azure Foundry transcription failed ({response.status_code}): "
                f"{response.text[:500]}"
            )

        body = response.json()
        combined = body.get("combinedPhrases") or []
        text = " ".join(str(p.get("text", "") or "").strip() for p in combined).strip()

        segments: list[dict[str, Any]] = []
        word_timestamps: list[dict[str, Any]] = []
        for phrase in body.get("phrases") or []:
            offset_ms = float(phrase.get("offsetMilliseconds", 0) or 0)
            duration_ms = float(phrase.get("durationMilliseconds", 0) or 0)
            seg_text = str(phrase.get("text", "") or "").strip()
            if seg_text:
                segments.append(
                    {
                        "text": seg_text,
                        "start": offset_ms / 1000.0,
                        "end": (offset_ms + duration_ms) / 1000.0,
                    }
                )
            for w in phrase.get("words") or []:
                w_off = float(w.get("offsetMilliseconds", 0) or 0)
                w_dur = float(w.get("durationMilliseconds", 0) or 0)
                w_text = str(w.get("text", "") or "").strip()
                if w_text:
                    word_timestamps.append(
                        {
                            "word": w_text,
                            "start": w_off / 1000.0,
                            "end": (w_off + w_dur) / 1000.0,
                            "confidence": float(w.get("confidence", 1.0) or 1.0),
                        }
                    )

        if progress_callback:
            progress_callback(1.0)

        return RawTranscription(
            text=text,
            language=(
                (body.get("phrases") or [{}])[0].get("locale") if body.get("phrases") else None
            ),
            word_timestamps=word_timestamps,
            segments=segments,
            request_bytes=request_bytes,
            response_bytes=len(response.content),
            byte_source=BYTE_SOURCE_WIRE,
        )

    def _postprocess(
        self,
        raw: RawTranscription,
        config: Any,
        duration_seconds: float,
    ) -> TranscriptionResult:
        """Postprocess raw transcription."""
        text = raw.text.strip()

        # Punctuation restoration (sync -- batch runs in worker thread already)
        if getattr(config, "punctuation", None) and getattr(config.punctuation, "enabled", False):
            try:
                from stt.punctuation.service import punctuate_sync

                texts_to_punctuate = [text]

                # Also punctuate segment texts
                segment_texts = []
                if config.timestamps.sentence_timestamps and raw.segments:
                    segment_texts = [
                        seg.get("text", "") if isinstance(seg, dict) else "" for seg in raw.segments
                    ]
                    texts_to_punctuate.extend(segment_texts)

                punct_model = getattr(config.punctuation, "model", None)
                results = punctuate_sync(texts_to_punctuate, batch_size=8, model_name=punct_model)
                text = results[0]

                if segment_texts:
                    for i, seg in enumerate(raw.segments):
                        if isinstance(seg, dict):
                            seg["text"] = results[i + 1]
            except Exception:
                logger.warning("Batch punctuation failed, using original text", exc_info=True)

        # Remove disfluencies
        if getattr(config, "remove_disfluencies", False):
            from stt.postprocessing.disfluency import remove_disfluencies

            text = remove_disfluencies(text)

        # Apply lowercase if configured
        if config.lowercase:
            text = text.lower()

        # Extract word timestamps
        word_timestamps = []
        if config.timestamps.word_timestamps and raw.word_timestamps:
            for wt in raw.word_timestamps:
                if isinstance(wt, dict):
                    word_timestamps.append(
                        WordTimestamp(
                            word=cast(str, wt.get("text", wt.get("word", ""))),
                            start_time=cast(float, wt.get("start", wt.get("start_time", 0.0))),
                            end_time=cast(float, wt.get("end", wt.get("end_time", 0.0))),
                            confidence=wt.get("confidence", 1.0),
                        )
                    )

        # Extract sentence timestamps (if available)
        sentence_timestamps = []
        if config.timestamps.sentence_timestamps and raw.segments:
            for seg in raw.segments:
                if isinstance(seg, dict):
                    sentence_timestamps.append(
                        SentenceTimestamp(
                            text=seg.get("text", ""),
                            start_time=seg.get("start", 0.0),
                            end_time=seg.get("end", 0.0),
                            english_text=seg.get("english_text"),
                        )
                    )

        return TranscriptionResult(
            text=text,
            language=raw.language,
            language_probability=raw.language_probability,
            duration_seconds=duration_seconds,
            word_timestamps=word_timestamps,
            sentence_timestamps=sentence_timestamps,
            segments=self._speaker_segments(raw),
            metadata={},
        )

    @staticmethod
    def _speaker_segments(raw: RawTranscription) -> list[AudioSegment]:
        """Carry the diarizer's labels onto the result's segment list.

        Diarization writes ``speaker_id``/``speaker_confidence`` onto the RAW engine
        segments (``_attach_speaker_metadata_to_segments``), and nothing then copied
        them onto the result — so ``TranscriptionResult.segments`` shipped EMPTY on
        every batch job. ``build_transcript_segments()`` attributes a sentence to the
        segment it overlaps most, so with nothing to join against every
        ``transcript_segments[].speaker`` was null even when diarization had MATCHED
        an enrolled voice profile and said so in ``metadata.diarization``. The same
        omission emptied ``to_dict()["segments"]``, which other consumers read.

        Sentences and these spans come from the same raw dicts, so the overlap join
        is exact by construction rather than approximate.
        """
        segments: list[AudioSegment] = []
        for seg in raw.segments:
            if not isinstance(seg, dict):
                continue
            start = seg.get("start", 0.0)
            end = seg.get("end", 0.0)
            if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
                continue
            speaker_id = seg.get("speaker_id")
            confidence = seg.get("speaker_confidence")
            segments.append(
                AudioSegment(
                    start_time=float(start),
                    end_time=float(end),
                    speaker_id=speaker_id if isinstance(speaker_id, str) and speaker_id else None,
                    speaker_confidence=(
                        float(confidence) if isinstance(confidence, (int, float)) else None
                    ),
                )
            )
        return segments


# Singleton instance
_service: BatchTranscriptionService | None = None


def get_batch_service() -> BatchTranscriptionService:
    """Get singleton batch transcription service."""
    global _service
    if _service is None:
        _service = BatchTranscriptionService()
    return _service

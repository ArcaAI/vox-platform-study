"""The vLLM adapter, exercised against a stand-in ``vllm`` module (no GPU, no vllm install).

The stand-in mirrors the vLLM surface the adapter depends on — verified against the
v0.30.0 sources and re-checked against v0.33.0 (TASK-1165): ``AsyncLLM.from_engine_args`` / ``generate(prompt, sampling_params,
request_id)`` / ``abort`` / ``shutdown``, ``vllm.inputs.ExplicitEncoderDecoderPrompt`` +
``TextPrompt`` (both TypedDicts), and ``SamplingParams``. What it CANNOT prove is that a
real engine accepts these objects — that is the GPU run's job (ticket README).

TASK-1164 adds the ``transcription`` family's surface: ``AsyncEngineArgs.create_model_config``
(``vllm/engine/arg_utils.py:1810``), ``vllm.model_executor.model_loader.get_model_cls``
(``model_loader/utils.py:270``), ``vllm.config.SpeechToTextParams`` (``config/speech_to_text.py:17``)
and the ``SupportsTranscription`` class methods (``model_executor/models/interfaces.py:1296``).
"""

from __future__ import annotations

import asyncio
import importlib.machinery
import sys
import types
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from hope_vllm.audio import MAX_WINDOW_SECONDS
from hope_vllm.core.config import Settings
from hope_vllm.engine.base import (
    DecoderBudgetError,
    DecodeRequest,
    EngineBuildRefused,
    UnsupportedLanguageError,
)
from hope_vllm.engine.transcription_adapter import VllmTranscriptionEngine
from hope_vllm.engine.vllm_backend import (
    VllmEngineFactory,
    VllmWhisperEngine,
    build_decoder_prompt,
    resolve_max_tokens,
)
from hope_vllm.spec import ResolvedServingSpec
from hope_vllm.tests.conftest import serving_spec_payload


class FakeAsyncLLM:
    created: list[FakeAsyncLLM] = []

    def __init__(self, args: Any) -> None:
        self.args = args
        self.calls: list[tuple[Any, Any, str]] = []
        self.aborted: list[str] = []
        self.hang = False
        self.shutdown_called = False
        self.model_config = SimpleNamespace(max_model_len=448)

    @classmethod
    def from_engine_args(cls, engine_args: Any) -> FakeAsyncLLM:
        inst = cls(engine_args)
        cls.created.append(inst)
        return inst

    async def generate(
        self, prompt: Any, sampling_params: Any, request_id: str
    ) -> AsyncIterator[Any]:
        self.calls.append((prompt, sampling_params, request_id))
        yield SimpleNamespace(
            outputs=[SimpleNamespace(text="partial", finish_reason=None)], metrics=None
        )
        if self.hang:
            await asyncio.sleep(10)
        yield SimpleNamespace(
            outputs=[SimpleNamespace(text=" final text ", finish_reason="stop")],
            metrics=SimpleNamespace(queued_ts=10.0, scheduled_ts=10.25),
        )

    async def abort(self, request_id: str) -> None:
        self.aborted.append(request_id)

    def shutdown(self) -> None:
        self.shutdown_called = True


class _Kwargs:
    def __init__(self, **kwargs: Any) -> None:
        self.kwargs = kwargs


class FakeEngineArgs(_Kwargs):
    """``AsyncEngineArgs``: ``create_model_config`` reads the checkpoint's config, no GPU."""

    def create_model_config(self) -> Any:
        return SimpleNamespace(model=self.kwargs["model"], max_model_len=1024)


class FakeTranscriptionModel:
    """A ``SupportsTranscription`` model class, shaped like vLLM 0.30.0's Cohere-Transcribe
    (``CohereAsrForConditionalGeneration``): token-id prompt, ``en`` default, own clip limit."""

    supports_transcription = True
    supported_languages = {"en": "English", "fr": "French"}
    sample_rate: float = 16_000
    max_audio_clip_s: int | None = 35
    prompts: list[Any] = []
    stt_config_calls: list[tuple[Any, str]] = []

    #: A stand-in for vLLM's Whisper ``LANGUAGES`` map: ISO 639-1 codes the base
    #: ``validate_language`` knows but this model does not speak.
    other_iso_languages = {"ml": "Malayalam", "hi": "Hindi"}

    @classmethod
    def validate_language(cls, language: str | None) -> str | None:
        """vLLM 0.30.0 (``interfaces.py:1361``): a valid ISO 639-1 code the model does NOT
        support only WARNS and is returned; only a non-ISO code raises. Cohere adds its own
        ``en`` default for an absent language."""
        if language is None:
            return "en"
        if language in cls.supported_languages or language in cls.other_iso_languages:
            return language
        raise ValueError(f"Unsupported language: {language!r}")

    @classmethod
    def get_speech_to_text_config(cls, model_config: Any, task_type: str) -> Any:
        cls.stt_config_calls.append((model_config, task_type))
        return SimpleNamespace(sample_rate=cls.sample_rate, max_audio_clip_s=cls.max_audio_clip_s)

    @classmethod
    def get_generation_prompt(cls, stt_params: Any) -> Any:
        cls.prompts.append(stt_params)
        return {
            "prompt_token_ids": [7, 8, 9],
            "multi_modal_data": {"audio": (stt_params.audio, stt_params.stt_config.sample_rate)},
        }

    @classmethod
    def post_process_output(cls, text: str) -> str:
        return text.replace("<|en|>", "")


class NotATranscriptionModel:
    """A text-generation class: vLLM has no ``SupportsTranscription`` for it."""


#: What the stand-in ``get_model_cls`` returns; a test swaps it.
MODEL_CLS: dict[str, type] = {"value": FakeTranscriptionModel}


@pytest.fixture
def fake_vllm(monkeypatch: pytest.MonkeyPatch) -> type[FakeAsyncLLM]:
    FakeAsyncLLM.created = []

    def module(name: str) -> types.ModuleType:
        mod = types.ModuleType(name)
        mod.__spec__ = importlib.machinery.ModuleSpec(name, None)
        monkeypatch.setitem(sys.modules, name, mod)
        return mod

    FakeTranscriptionModel.prompts = []
    FakeTranscriptionModel.stt_config_calls = []
    FakeTranscriptionModel.sample_rate = 16_000
    FakeTranscriptionModel.max_audio_clip_s = 35
    MODEL_CLS["value"] = FakeTranscriptionModel

    root = module("vllm")
    root.AsyncEngineArgs = FakeEngineArgs  # type: ignore[attr-defined]
    root.SamplingParams = type("SamplingParams", (_Kwargs,), {})  # type: ignore[attr-defined]
    config = module("vllm.config")
    config.SpeechToTextParams = SimpleNamespace  # type: ignore[attr-defined]  # a dataclass in vLLM
    module("vllm.model_executor")
    loader = module("vllm.model_executor.model_loader")
    loader.get_model_cls = lambda model_config: MODEL_CLS["value"]  # type: ignore[attr-defined]
    inputs = module("vllm.inputs")
    inputs.ExplicitEncoderDecoderPrompt = dict  # type: ignore[attr-defined]  # TypedDicts in vLLM
    inputs.TextPrompt = dict  # type: ignore[attr-defined]
    module("vllm.v1")
    module("vllm.v1.engine")
    async_llm = module("vllm.v1.engine.async_llm")
    async_llm.AsyncLLM = FakeAsyncLLM  # type: ignore[attr-defined]
    return FakeAsyncLLM


TOKENIZER_DIRS: list[str] = []


def _count_chars_as_tokens(model_dir: str) -> Any:
    """Stand-in tokenizer: every special token counts 1, i.e. 4 for the bare prompt."""
    TOKENIZER_DIRS.append(model_dir)
    return lambda text: text.count("<|")


#: Where the stand-in resolver "finds" the weights — always a LOCAL directory.
RESOLVED_DIR = Path("/resolved/snapshots/abc123")


class FakeResolver:
    """Records what the factory asks to resolve; returns a local directory (OD-7)."""

    def __init__(self) -> None:
        self.calls: list[ResolvedServingSpec] = []

    async def resolve(self, model: ResolvedServingSpec) -> Path:
        self.calls.append(model)
        return RESOLVED_DIR


#: The card the stand-in NVML reports: 16 GiB, the dev RTX 2000 Ada.
DEVICE_TOTAL_GIB = 16.0


@pytest.fixture
def settings() -> Settings:
    return Settings()


@pytest.fixture
def resolver() -> FakeResolver:
    return FakeResolver()


@pytest.fixture
def capability() -> dict[str, tuple[int, int] | None]:
    """The GPU the factory sees — sm_89 (the dev RTX 2000 Ada) unless a test says otherwise."""
    return {"value": (8, 9)}


@pytest.fixture
def factory(
    settings: Settings, resolver: FakeResolver, capability: dict[str, tuple[int, int] | None]
) -> VllmEngineFactory:
    TOKENIZER_DIRS.clear()
    return VllmEngineFactory(
        settings,
        source_resolver=resolver,
        token_counter_loader=_count_chars_as_tokens,
        cuda_capability=lambda: capability["value"],
        device_total_gib=lambda: DEVICE_TOTAL_GIB,
    )


def make_spec(**overrides: object) -> ResolvedServingSpec:
    return ResolvedServingSpec.model_validate(serving_spec_payload(**overrides))


def decode_request(**overrides: Any) -> DecodeRequest:
    fields: dict[str, Any] = {
        "audio": np.zeros(16_000, dtype=np.float32),
        "language": "ml",
        "prompt": None,
        "temperature": 0.0,
        "max_tokens": None,
        "request_id": "req-1",
    }
    fields.update(overrides)
    return DecodeRequest(**fields)


# ── pure helpers ────────────────────────────────────────────────────────────


def test_decoder_prompt_is_whisper_transcribe_without_timestamps() -> None:
    assert (
        build_decoder_prompt("ml", None)
        == "<|startoftranscript|><|ml|><|transcribe|><|notimestamps|>"
    )


def test_previous_text_uses_whispers_real_startofprev_token() -> None:
    """vLLM 0.30.0's own server writes `<|prev|>`, which is not a Whisper special token."""
    assert build_decoder_prompt("en", "fever since monday").startswith(
        "<|startofprev|>fever since monday<|startoftranscript|><|en|>"
    )


def test_max_tokens_defaults_to_the_remaining_decoder_context() -> None:
    assert resolve_max_tokens(None, max_model_len=448, prompt_tokens=4) == 444


def test_requested_max_tokens_is_clamped_to_the_context() -> None:
    assert resolve_max_tokens(120, max_model_len=448, prompt_tokens=4) == 120
    assert resolve_max_tokens(1000, max_model_len=448, prompt_tokens=4) == 444


def test_a_prompt_that_fills_the_decoder_context_is_refused() -> None:
    with pytest.raises(DecoderBudgetError):
        resolve_max_tokens(None, max_model_len=448, prompt_tokens=448)


# ── lazy import + availability ──────────────────────────────────────────────


def test_importing_the_adapter_does_not_import_vllm() -> None:
    assert "vllm" not in sys.modules


def test_factory_is_unavailable_when_vllm_is_not_installed() -> None:
    reason = VllmEngineFactory(Settings()).availability()
    assert reason is not None and "vllm" in reason


def test_factory_is_available_when_vllm_is_importable(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    assert factory.availability() is None


# ── build ───────────────────────────────────────────────────────────────────


async def test_build_passes_the_resolved_spec_and_engine_tuning(  # type: ignore[no-untyped-def]
    fake_vllm, factory, resolver
) -> None:
    spec = make_spec(quantization="fp8", maxModelLen=448, computeType="bfloat16")
    await factory.build(spec)

    assert resolver.calls == [spec]
    (engine,) = fake_vllm.created
    kwargs = engine.args.kwargs
    assert kwargs["model"] == str(RESOLVED_DIR)  # the resolved LOCAL directory
    assert kwargs.get("revision") is None  # a local directory has no revision
    assert kwargs["dtype"] == "bfloat16"
    assert kwargs["quantization"] == "fp8_per_tensor"
    assert kwargs["max_model_len"] == 448
    # 3 GiB (the conftest spec) of a 16 GiB card, rounded to 3 places.
    assert kwargs["gpu_memory_utilization"] == 0.188
    assert kwargs["max_num_seqs"] == 64
    assert kwargs["enforce_eager"] is False
    assert kwargs["limit_mm_per_prompt"] == {"audio": 1}
    # vLLM's own `vllm:*` series on; its request logging (which would carry transcripts) off.
    # vLLM's `model_name` metric label is the SLUG, never a bucket path.
    assert kwargs["served_model_name"] == spec.slug
    assert kwargs["disable_log_stats"] is False
    assert kwargs["enable_log_requests"] is False
    assert TOKENIZER_DIRS == [str(RESOLVED_DIR)]  # the tokenizer loads from the same dir


async def test_vllm_is_never_handed_a_repo_id(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    """An HF-only row still reaches vLLM as the directory the resolver pulled into."""
    await factory.build(make_spec(localPath=None, sourceRevision="abc123"))
    kwargs = fake_vllm.created[0].args.kwargs
    assert kwargs["model"] == str(RESOLVED_DIR)
    assert "taphuynh/" not in str(kwargs)
    assert kwargs.get("revision") is None


@pytest.mark.parametrize(
    ("registry", "vllm"), [(None, None), ("none", None), ("awq", "awq"), ("gptq", "gptq")]
)
async def test_quantization_passes_through_to_vllm(  # type: ignore[no-untyped-def]
    fake_vllm, factory, registry: str | None, vllm: str | None
) -> None:
    await factory.build(make_spec(quantization=registry))
    assert fake_vllm.created[0].args.kwargs["quantization"] == vllm


async def test_a_quantization_vllm_has_no_method_for_is_refused_before_any_pull(  # type: ignore[no-untyped-def]
    fake_vllm, factory, resolver
) -> None:
    with pytest.raises(EngineBuildRefused) as caught:
        await factory.build(make_spec(quantization="int8"))
    assert caught.value.code == "QUANTIZATION_UNSUPPORTED"
    assert resolver.calls == [] and fake_vllm.created == []


@pytest.mark.parametrize("sm", [(8, 6), (8, 0), (7, 5)])
async def test_fp8_below_sm89_is_refused_by_name_before_any_pull(  # type: ignore[no-untyped-def]
    fake_vllm, factory, resolver, capability, sm: tuple[int, int]
) -> None:
    """OD-11: production A6000 is sm_86 — fp8 is refused there until measured."""
    capability["value"] = sm
    with pytest.raises(EngineBuildRefused) as caught:
        await factory.build(make_spec(quantization="fp8"))
    assert caught.value.code == "QUANTIZATION_UNSUPPORTED_ON_GPU"
    assert f"sm_{sm[0]}{sm[1]}" in str(caught.value)
    assert resolver.calls == [] and fake_vllm.created == []


@pytest.mark.parametrize("sm", [(8, 9), (9, 0), (12, 0)])
async def test_fp8_on_sm89_or_newer_is_passed_through(  # type: ignore[no-untyped-def]
    fake_vllm, factory, capability, sm: tuple[int, int]
) -> None:
    capability["value"] = sm
    await factory.build(make_spec(quantization="fp8"))
    assert fake_vllm.created[0].args.kwargs["quantization"] == "fp8_per_tensor"


async def test_registry_fp8_is_vllms_online_per_tensor_method(  # type: ignore[no-untyped-def]
    fake_vllm, factory
) -> None:
    """TASK-1165: since vLLM 0.31 the `fp8` method only loads FP8-SERIALISED checkpoints
    (`Fp8Config` raises for online quantization; 0.33 still maps it with a deprecation
    warning). The registry's `fp8` means online FP8 of an fp16/bf16 checkpoint, which is
    vLLM's `fp8_per_tensor` shorthand — never the deprecated name."""
    await factory.build(make_spec(quantization="fp8"))
    assert fake_vllm.created[0].args.kwargs["quantization"] == "fp8_per_tensor"


async def test_the_arch_guard_only_looks_at_the_gpu_for_fp8(  # type: ignore[no-untyped-def]
    fake_vllm, factory, capability
) -> None:
    capability["value"] = (7, 5)
    await factory.build(make_spec(quantization="none"))
    assert fake_vllm.created[0].args.kwargs["quantization"] is None


async def test_gpu_memory_utilization_is_the_specs_gib_over_the_device_total(  # type: ignore[no-untyped-def]
    fake_vllm, factory
) -> None:
    """D-11: sizing is GiB on the model row, converted to vLLM's fraction at build."""
    await factory.build(make_spec(vramGiB=5))
    assert fake_vllm.created[0].args.kwargs["gpu_memory_utilization"] == 0.312


@pytest.mark.parametrize(
    ("max_num_seqs", "enforce_eager", "expected"),
    [(None, None, (64, False)), (16, True, (16, True)), (128, False, (128, False))],
)
async def test_batch_cap_and_eager_come_from_the_spec_engine(  # type: ignore[no-untyped-def]
    fake_vllm, factory, max_num_seqs, enforce_eager, expected
) -> None:
    await factory.build(make_spec(maxNumSeqs=max_num_seqs, enforceEager=enforce_eager))
    kwargs = fake_vllm.created[0].args.kwargs
    assert (kwargs["max_num_seqs"], kwargs["enforce_eager"]) == expected


async def test_each_build_sizes_its_own_engine(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    await factory.build(make_spec(runtimeKey="small", vramGiB=2))
    await factory.build(make_spec(runtimeKey="big", vramGiB=8, maxNumSeqs=8))
    small, big = (engine.args.kwargs for engine in fake_vllm.created)
    assert (small["gpu_memory_utilization"], small["max_num_seqs"]) == (0.125, 64)
    assert (big["gpu_memory_utilization"], big["max_num_seqs"]) == (0.5, 8)


def test_the_default_device_total_reads_nvml_device_0_without_cuda(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`pynvml` (vLLM's own `nvidia-ml-py`) answers without creating a CUDA context."""
    from hope_vllm.engine.vllm_backend import nvml_device_total_gib

    calls: list[str] = []
    nvml = types.ModuleType("pynvml")
    nvml.__spec__ = importlib.machinery.ModuleSpec("pynvml", None)
    nvml.nvmlInit = lambda: calls.append("init")  # type: ignore[attr-defined]
    nvml.nvmlShutdown = lambda: calls.append("shutdown")  # type: ignore[attr-defined]

    def handle(index: int) -> str:
        calls.append(f"handle-{index}")
        return "h0"

    nvml.nvmlDeviceGetHandleByIndex = handle  # type: ignore[attr-defined]
    nvml.nvmlDeviceGetMemoryInfo = lambda h: SimpleNamespace(total=16 * 2**30)  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pynvml", nvml)

    assert nvml_device_total_gib() == 16.0
    assert calls == ["init", "handle-0", "shutdown"]


def test_importing_the_adapter_does_not_import_pynvml() -> None:
    assert "pynvml" not in sys.modules


# ── transcribe ──────────────────────────────────────────────────────────────


async def test_transcribe_sends_whispers_encoder_decoder_prompt(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(make_spec())
    audio = np.linspace(-0.5, 0.5, 16_000, dtype=np.float32)

    result = await engine.transcribe(decode_request(audio=audio, temperature=0.1, max_tokens=100))

    prompt, params, request_id = fake_vllm.created[0].calls[0]
    assert prompt["encoder_prompt"]["prompt"] == ""
    sent_audio, rate = prompt["encoder_prompt"]["multi_modal_data"]["audio"]
    assert rate == 16_000 and sent_audio is audio
    assert prompt["decoder_prompt"] == {
        "prompt": "<|startoftranscript|><|ml|><|transcribe|><|notimestamps|>"
    }
    assert params.kwargs["temperature"] == pytest.approx(0.1)
    assert params.kwargs["max_tokens"] == 100
    assert params.kwargs["skip_special_tokens"] is True
    assert request_id == "req-1"
    assert result.text == "final text"
    assert result.finish_reason == "stop"
    assert result.engine_queue_ms == pytest.approx(250.0)
    assert result.decode_ms >= 0


async def test_unset_max_tokens_uses_the_whole_remaining_context(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(make_spec())
    await engine.transcribe(decode_request())
    params = fake_vllm.created[0].calls[0][1]
    assert params.kwargs["max_tokens"] == 448 - 4  # never vLLM's silent default of 16


async def test_an_over_asked_max_tokens_reaches_the_engine_clamped_to_the_context(  # type: ignore[no-untyped-def]
    fake_vllm, factory
) -> None:
    """TASK-1165 / vLLM #57035 (0.32): `max_tokens` became a pure upper bound, no longer
    validated against the context. The adapter never relied on vLLM for that: it clamps to
    the 448-token decoder budget itself, so the engine sees the same number on 0.30 and 0.33
    and an exhausted budget still ends as `finish_reason: length`."""
    engine = await factory.build(make_spec())
    await engine.transcribe(decode_request(max_tokens=10_000))
    params = fake_vllm.created[0].calls[0][1]
    assert params.kwargs["max_tokens"] == 448 - 4


async def test_a_cancelled_request_is_aborted_inside_the_engine(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(make_spec())
    fake_vllm.created[0].hang = True

    task = asyncio.create_task(engine.transcribe(decode_request(request_id="req-cancel")))
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert fake_vllm.created[0].aborted == ["req-cancel"]


async def test_shutdown_stops_the_engine(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(make_spec())
    await engine.shutdown()
    assert fake_vllm.created[0].shutdown_called is True


async def test_engine_shutdown_is_idempotent(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    calls: list[int] = []
    engine = await factory.build(make_spec())
    fake_vllm.created[0].shutdown = lambda: calls.append(1)
    await asyncio.gather(engine.shutdown(), engine.shutdown())
    await engine.shutdown()
    assert calls == [1]


async def test_the_whisper_engine_states_whispers_30_s_clip_limit(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(make_spec())
    assert isinstance(engine, VllmWhisperEngine)
    assert engine.max_audio_seconds == MAX_WINDOW_SECONDS == 30.0


# ── TASK-1164: the `transcription` family (vLLM's own SupportsTranscription) ──


def transcription_spec(**overrides: object) -> ResolvedServingSpec:
    fields: dict[str, object] = {
        "slug": "cohere-transcribe-03-2026-vllm",
        "runtimeKey": "model-cohere:v1",
        "family": "transcription",
        "computeType": "bfloat16",
    }
    fields.update(overrides)
    return make_spec(**fields)


async def test_a_whisper_row_never_asks_vllm_for_its_model_class(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    MODEL_CLS["value"] = NotATranscriptionModel  # would refuse, if it were consulted
    engine = await factory.build(make_spec())
    assert isinstance(engine, VllmWhisperEngine)
    assert FakeTranscriptionModel.stt_config_calls == []


async def test_a_transcription_row_builds_the_generic_engine_with_the_same_tuning(  # type: ignore[no-untyped-def]
    fake_vllm, factory, resolver
) -> None:
    spec = transcription_spec(maxModelLen=1024)
    engine = await factory.build(spec)

    assert isinstance(engine, VllmTranscriptionEngine)
    assert resolver.calls == [spec]
    kwargs = fake_vllm.created[0].args.kwargs
    assert kwargs["model"] == str(RESOLVED_DIR)
    assert kwargs["served_model_name"] == spec.slug
    assert kwargs["dtype"] == "bfloat16"
    assert kwargs["max_model_len"] == 1024
    assert kwargs["gpu_memory_utilization"] == 0.188
    assert kwargs["limit_mm_per_prompt"] == {"audio": 1}
    assert kwargs["enable_log_requests"] is False and kwargs["disable_log_stats"] is False
    # The clip limit is the MODEL's (`get_speech_to_text_config`, task `transcribe`).
    ((model_config, task),) = FakeTranscriptionModel.stt_config_calls
    assert task == "transcribe" and model_config.model == str(RESOLVED_DIR)
    assert engine.max_audio_seconds == 35.0
    # No Whisper tokenizer is loaded for a family that builds its own prompt.
    assert TOKENIZER_DIRS == []


async def test_a_model_without_a_clip_limit_states_none(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    FakeTranscriptionModel.max_audio_clip_s = None
    engine = await factory.build(transcription_spec())
    assert engine.max_audio_seconds is None


async def test_a_class_that_is_not_supports_transcription_is_refused_before_the_engine_loads(  # type: ignore[no-untyped-def]
    fake_vllm, factory
) -> None:
    MODEL_CLS["value"] = NotATranscriptionModel
    with pytest.raises(EngineBuildRefused) as caught:
        await factory.build(transcription_spec())
    assert caught.value.code == "FAMILY_UNSUPPORTED"
    assert "NotATranscriptionModel" in str(caught.value)
    assert fake_vllm.created == []  # nothing reached the GPU


async def test_a_model_wanting_another_sample_rate_is_refused_by_name(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    """The route resamples every window to 16 kHz; a model wanting another rate would get the
    wrong audio silently, so it is refused before the engine loads."""
    FakeTranscriptionModel.sample_rate = 24_000
    with pytest.raises(EngineBuildRefused) as caught:
        await factory.build(transcription_spec())
    assert caught.value.code == "SAMPLE_RATE_UNSUPPORTED"
    assert fake_vllm.created == []


async def test_transcribe_asks_the_model_class_for_its_prompt(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(transcription_spec())
    audio = np.linspace(-0.5, 0.5, 16_000, dtype=np.float32)

    result = await engine.transcribe(
        decode_request(audio=audio, language="fr", temperature=0.2, request_id="req-c")
    )

    (stt_params,) = FakeTranscriptionModel.prompts
    assert stt_params.audio is audio
    assert stt_params.language == "fr"
    assert stt_params.task_type == "transcribe"
    assert stt_params.request_prompt == ""
    assert stt_params.stt_config.max_audio_clip_s == 35
    assert stt_params.model_config is fake_vllm.created[0].model_config
    prompt, params, request_id = fake_vllm.created[0].calls[0]
    assert prompt["prompt_token_ids"] == [7, 8, 9]
    assert prompt["multi_modal_data"]["audio"][0] is audio
    assert request_id == "req-c"
    assert params.kwargs["temperature"] == pytest.approx(0.2)
    # `None`: vLLM itself fills `max_model_len − prompt length` (audio tokens included) —
    # never the SamplingParams default of 16 (`v1/engine/input_processor.py:368`).
    assert params.kwargs["max_tokens"] is None
    assert params.kwargs["skip_special_tokens"] is True
    assert result.text == "final text"
    assert result.finish_reason == "stop"
    assert result.engine_queue_ms == pytest.approx(250.0)


async def test_the_models_own_post_processing_runs_on_the_text(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(transcription_spec())

    async def tagged(prompt: Any, params: Any, request_id: str) -> AsyncIterator[Any]:
        yield SimpleNamespace(
            outputs=[SimpleNamespace(text="<|en|> chest pain ", finish_reason="stop")],
            metrics=None,
        )

    fake_vllm.created[0].generate = tagged
    result = await engine.transcribe(decode_request(language="en"))
    assert result.text == "chest pain"


async def test_a_prompt_and_a_requested_budget_pass_through(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(transcription_spec())
    await engine.transcribe(decode_request(language="en", prompt="fever", max_tokens=200))
    assert FakeTranscriptionModel.prompts[0].request_prompt == "fever"
    assert fake_vllm.created[0].calls[0][1].kwargs["max_tokens"] == 200


async def test_an_absent_language_is_the_models_decision(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(transcription_spec())
    await engine.transcribe(decode_request(language=None))
    assert FakeTranscriptionModel.prompts[0].language == "en"  # Cohere's own default


async def test_a_language_the_model_does_not_speak_is_refused_by_name(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(transcription_spec())
    with pytest.raises(UnsupportedLanguageError) as caught:
        await engine.transcribe(decode_request(language="ml"))
    assert "ml" in str(caught.value)
    assert fake_vllm.created[0].calls == []  # nothing was submitted


async def test_a_code_vllm_itself_rejects_is_refused_by_name(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(transcription_spec())
    with pytest.raises(UnsupportedLanguageError):
        await engine.transcribe(decode_request(language="xx"))
    assert fake_vllm.created[0].calls == []


async def test_a_model_declaring_no_languages_leaves_it_to_validate_language(  # type: ignore[no-untyped-def]
    fake_vllm, factory, monkeypatch
) -> None:
    monkeypatch.setattr(FakeTranscriptionModel, "supported_languages", {})
    engine = await factory.build(transcription_spec())
    await engine.transcribe(decode_request(language="ml"))
    assert FakeTranscriptionModel.prompts[0].language == "ml"


async def test_a_cancelled_transcription_is_aborted_inside_the_engine(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    engine = await factory.build(transcription_spec())
    fake_vllm.created[0].hang = True
    task = asyncio.create_task(engine.transcribe(decode_request(language="en", request_id="r-x")))
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert fake_vllm.created[0].aborted == ["r-x"]


async def test_the_transcription_engine_shuts_down_once(fake_vllm, factory) -> None:  # type: ignore[no-untyped-def]
    calls: list[int] = []
    engine = await factory.build(transcription_spec())
    fake_vllm.created[0].shutdown = lambda: calls.append(1)
    await asyncio.gather(engine.shutdown(), engine.shutdown())
    await engine.shutdown()
    assert calls == [1]

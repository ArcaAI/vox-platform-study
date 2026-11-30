"""Synthetic ASR engine — a TEST-ONLY stand-in for the CPU-only multi-node lab (TASK-1184 W0).

The lab's first phase has no GPUs (OD-17), yet the resilience experiments (E-2, E-4 to E-6,
E-8, E-13 to E-15) need live streaming sessions that behave like real ones from the gateway's
and Redis's point of view: frames in, partials and finals out, at a realistic pace, sometimes
slow, sometimes failing. This engine gives exactly that and nothing else. It loads no model,
imports no ML stack and touches no GPU.

What it is NOT: a product feature. It is never a catalogue entry — it is absent from the Prisma
``AiModelFormat`` enum, from every seed, from the engine-name table a spec is parsed through
and from the language-mode catalogue. The only way to reach it is the deployment switch
:data:`ENV_VAR`, which a lab overlay sets and no tenant, agent or admin screen can.

Production refusal, in three independent places (each tested)
    1. :func:`validate_at_startup` — a pod that boots with the switch on in a deployed
       environment never comes up.
    2. :func:`resolve_synthetic_asr` — the session manager asks this once per ASR load; it
       raises :class:`SyntheticAsrRefusedError` rather than return a config.
    3. ``SyntheticEngine.make_streaming_callable`` — even a caller that builds a synthetic
       ``LoadedModel`` by hand cannot get a callable without passing 2 again.

The environment test is deliberately STRICTER than ``stt.core.service_auth.is_local_environment``:
it reads BOTH ``DEPLOYMENT_ENVIRONMENT`` and ``NODE_ENV``, and refuses when EITHER names a
deployed environment. The base manifest sets ``NODE_ENV=production``; a dev-looking
``DEPLOYMENT_ENVIRONMENT`` must not rescue it. A lab overlay therefore sets
``NODE_ENV=development`` (as the dev overlay does) and ``DEPLOYMENT_ENVIRONMENT`` to ``dev`` or
``lab``. An unrecognised value counts as deployed (fail closed).

Configuration (one variable, JSON; tiering per rule 00)
    ``STT_SYNTHETIC_ASR`` — unset or empty means the engine does not exist. A deployment
    identity switch is the one thing that must NOT live in a DB-config tier: any admin-writable
    tier would let a tenant turn a fake transcriber on. Its tuning rides in the same value so
    the switch adds ONE environment variable, not six::

        {"realtime_factor": 0.1,     # required: decode seconds per audio second. No tuned default.
         "jitter_ms": 30,            # uniform extra latency per decode, [0, jitter_ms]
         "error_rate": 0.0,          # probability a decode raises SyntheticAsrInjectedError
         "stall_rate": 0.0,          # probability a decode stalls for stall_ms first
         "stall_ms": 0,
         "seed": 0}                  # makes jitter / error / stall draws reproducible

Determinism
    The text is a pure function of the samples: the audio is cut into fixed windows and each
    non-silent window yields one word, chosen by a hash of the window's quantised samples. A
    longer window therefore EXTENDS a shorter one (the prefix is stable, which is what
    local-agreement streaming relies on) and the same audio always yields the same transcript.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import random
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import numpy as np
import structlog

if TYPE_CHECKING:
    from stt.models.base_loader import LoadedModel

logger = structlog.get_logger(__name__)

#: The ONE deployment switch. Declared in ``turbo.json#globalEnv`` / ``.env.sample`` by env-sync.
ENV_VAR = "STT_SYNTHETIC_ASR"

SYNTHETIC_MODEL_SLUG = "synthetic-asr"

#: Environment names in which the engine may run. Anything else (``production``, ``prod``,
#: ``staging``, a typo) is a DEPLOYED environment and the engine is refused.
_ALLOWED_ENVIRONMENTS = frozenset({"dev", "development", "test", "local", "lab"})

# Fixture shape of the generated transcript — what a "word" is — not product configuration.
_WINDOW_S = 0.4
_SILENCE_PEAK = 1e-3
_LEXICON = (
    "patient",
    "reports",
    "mild",
    "chest",
    "pain",
    "since",
    "morning",
    "blood",
    "pressure",
    "normal",
    "heart",
    "rate",
    "steady",
    "no",
    "fever",
    "cough",
    "cold",
    "headache",
    "nausea",
    "dizzy",
    "allergy",
    "none",
    "known",
    "history",
    "diabetes",
    "insulin",
    "dose",
    "daily",
    "advice",
    "rest",
    "fluids",
    "review",
    "tomorrow",
    "scan",
    "ordered",
    "lungs",
    "clear",
    "pulse",
    "regular",
    "weight",
    "stable",
    "sleep",
    "poor",
    "appetite",
    "good",
    "follow",
    "up",
    "week",
)

_KNOWN_KEYS = frozenset(
    {"realtime_factor", "jitter_ms", "error_rate", "stall_rate", "stall_ms", "seed"}
)


class SyntheticAsrRefusedError(RuntimeError):
    """The synthetic engine was requested somewhere it must never run (or is switched off)."""


class SyntheticAsrConfigError(ValueError):
    """``STT_SYNTHETIC_ASR`` is set to something this engine cannot run with."""


class SyntheticAsrInjectedError(RuntimeError):
    """A deliberately injected decode failure (``error_rate``). Never a real engine fault."""


@dataclass(frozen=True)
class SyntheticAsrConfig:
    realtime_factor: float
    jitter_ms: float = 0.0
    error_rate: float = 0.0
    stall_rate: float = 0.0
    stall_ms: float = 0.0
    seed: int = 0


def _number(data: Mapping[str, Any], key: str, *, low: float, high: float | None = None) -> float:
    value = data[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SyntheticAsrConfigError(f"{ENV_VAR}: '{key}' must be a number, got {value!r}")
    if value < low or (high is not None and value > high):
        bound = f"[{low}, {high}]" if high is not None else f">= {low}"
        raise SyntheticAsrConfigError(f"{ENV_VAR}: '{key}' must be {bound}, got {value!r}")
    return float(value)


def parse_config(raw: str | None) -> SyntheticAsrConfig | None:
    """Parse the switch value. ``None`` for unset/blank; :class:`SyntheticAsrConfigError` if bad."""
    if raw is None or not raw.strip():
        return None
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise SyntheticAsrConfigError(f"{ENV_VAR} is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise SyntheticAsrConfigError(f"{ENV_VAR} must be a JSON object")
    unknown = sorted(set(data) - _KNOWN_KEYS)
    if unknown:
        raise SyntheticAsrConfigError(f"{ENV_VAR}: unknown keys {unknown}")
    if "realtime_factor" not in data:
        raise SyntheticAsrConfigError(f"{ENV_VAR}: 'realtime_factor' is required")
    seed = data.get("seed", 0)
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise SyntheticAsrConfigError(f"{ENV_VAR}: 'seed' must be an integer, got {seed!r}")
    stall_rate = _number(data, "stall_rate", low=0.0, high=1.0) if "stall_rate" in data else 0.0
    stall_ms = _number(data, "stall_ms", low=0.0) if "stall_ms" in data else 0.0
    if stall_rate > 0.0 and stall_ms <= 0.0:
        raise SyntheticAsrConfigError(f"{ENV_VAR}: 'stall_rate' > 0 needs a 'stall_ms' > 0")
    return SyntheticAsrConfig(
        realtime_factor=_number(data, "realtime_factor", low=0.0),
        jitter_ms=_number(data, "jitter_ms", low=0.0) if "jitter_ms" in data else 0.0,
        error_rate=_number(data, "error_rate", low=0.0, high=1.0) if "error_rate" in data else 0.0,
        stall_rate=stall_rate,
        stall_ms=stall_ms,
        seed=seed,
    )


def _deployed(environ: Mapping[str, str]) -> str | None:
    """The first environment variable naming a deployed environment, else ``None``."""
    for name in ("DEPLOYMENT_ENVIRONMENT", "NODE_ENV"):
        value = (environ.get(name) or "").strip().lower()
        if value and value not in _ALLOWED_ENVIRONMENTS:
            return f"{name}={value}"
    return None


def resolve_synthetic_asr(environ: Mapping[str, str] | None = None) -> SyntheticAsrConfig | None:
    """The active synthetic-engine config, or ``None`` when the switch is off.

    Raises :class:`SyntheticAsrRefusedError` when the switch is ON in a deployed environment —
    the caller must not quietly fall back to a real engine and hide a misconfigured production.
    """
    env = os.environ if environ is None else environ
    config = parse_config(env.get(ENV_VAR))
    if config is None:
        return None
    where = _deployed(env)
    if where is not None:
        raise SyntheticAsrRefusedError(
            f"{ENV_VAR} is set but {where} is a deployed environment; the synthetic ASR engine "
            "is test-only and is refused outside dev, test, local and lab"
        )
    return config


def validate_at_startup() -> SyntheticAsrConfig | None:
    """Fail fast: call from ``lifespan``. Logs once when the engine is live."""
    config = resolve_synthetic_asr()
    if config is not None:
        logger.warning(
            "stt.synthetic_asr_enabled",
            realtime_factor=config.realtime_factor,
            jitter_ms=config.jitter_ms,
            error_rate=config.error_rate,
            stall_rate=config.stall_rate,
            stall_ms=config.stall_ms,
            seed=config.seed,
        )
    return config


def synthetic_loaded_model(config: SyntheticAsrConfig) -> LoadedModel:
    """A ``LoadedModel`` that holds the config and no weights."""
    # Imported here so this module (and the registry's import-time check of ENV_VAR) stays
    # import-cheap: `stt.models` is a heavy package.
    from stt.models.base_loader import LoadedModel
    from stt.pipeline.dto import AiModelFormat

    return LoadedModel(
        model_id=SYNTHETIC_MODEL_SLUG,
        model_slug=SYNTHETIC_MODEL_SLUG,
        model=config,
        format=AiModelFormat.SYNTHETIC,
        memory_mb=0,
        device="remote",
    )


SleepFn = Callable[[float], Awaitable[None]]


class SyntheticAsrAdapter:
    """Async streaming ASR callable: ``(samples, sample_rate, *, prompt) -> result``."""

    def __init__(self, config: SyntheticAsrConfig, *, sleep: SleepFn = asyncio.sleep) -> None:
        self._config = config
        self._sleep = sleep
        self._rng = random.Random(config.seed)

    async def __call__(
        self,
        samples: np.ndarray,
        sample_rate: int,
        *,
        prompt: str | None = None,  # noqa: ARG002 — no text conditioning
    ) -> dict[str, Any]:
        cfg = self._config
        audio = np.asarray(samples, dtype=np.float32)
        duration = len(audio) / float(sample_rate) if sample_rate else 0.0

        # Fixed draw order per call keeps a seeded run reproducible.
        jitter = self._rng.uniform(0.0, cfg.jitter_ms) / 1000.0 if cfg.jitter_ms else 0.0
        stalled = cfg.stall_rate > 0.0 and self._rng.random() < cfg.stall_rate
        failed = cfg.error_rate > 0.0 and self._rng.random() < cfg.error_rate

        await self._sleep(duration * cfg.realtime_factor + jitter)
        if stalled:
            await self._sleep(cfg.stall_ms / 1000.0)
        if failed:
            raise SyntheticAsrInjectedError("injected synthetic ASR failure (error_rate)")

        words = _words_for(audio, sample_rate)
        text = " ".join(w["word"] for w in words)
        return {
            "text": text,
            "language": None,
            "word_timestamps": [{**w, "confidence": 1.0} for w in words],
            "segments": ([{"text": text, "start": 0.0, "end": duration}] if text else []),
        }


def _words_for(audio: np.ndarray, sample_rate: int) -> list[dict[str, Any]]:
    step = max(1, int(_WINDOW_S * sample_rate)) if sample_rate else 0
    if not step:
        return []
    words: list[dict[str, Any]] = []
    for start in range(0, len(audio), step):
        window = audio[start : start + step]
        # Only COMPLETE windows speak: a partial trailing window changes content as the buffer
        # grows, which would make the prefix of a longer decode differ from a shorter one.
        if len(window) < step or float(np.max(np.abs(window))) < _SILENCE_PEAK:
            continue
        quantised = np.clip(np.round(window * 1024.0), -32768, 32767).astype(np.int16)
        # The window index is part of the hash: a steady tone would otherwise repeat one word.
        # It is also what makes the prefix of a longer decode equal the shorter decode.
        digest = hashlib.blake2b(
            start.to_bytes(8, "big") + quantised.tobytes(), digest_size=4
        ).digest()
        word = _LEXICON[int.from_bytes(digest, "big") % len(_LEXICON)]
        words.append(
            {
                "word": word,
                "start": start / float(sample_rate),
                "end": (start + step) / float(sample_rate),
            }
        )
    return words

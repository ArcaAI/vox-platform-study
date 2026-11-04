"""Which remote-serving engine a model row selects (TASK-1021 `vllm`, TASK-1150 `openai-compatible`).

Both rows keep their artifact ``format`` (``SAFETENSOR``, ...): the engine is chosen by
``AiModel.libraryName``. Every pre-load decision that branches on the engine asks here, so a
third remote engine is one line and not a hunt through the batch, session and worker paths.
"""

from __future__ import annotations

from typing import Any

from ..pipeline.dto import AiModelFormat
from .openai_compatible_loader import is_openai_compatible_served
from .vllm_loader import is_vllm_served


def served_engine_format(model_config: Any) -> AiModelFormat | None:
    """The stt-side pseudo-format a library-selected remote row runs as, else ``None``."""
    if is_vllm_served(model_config):
        return AiModelFormat.VLLM
    if is_openai_compatible_served(model_config):
        return AiModelFormat.OPENAI_COMPATIBLE
    return None


#: TASK-1150 — the engine each remote library runs as. A tenant-declared row carries the catalogue
#: format ``CLOUD_API``, "no artifact", which is not an engine: its library says what runs it.
_ENGINE_FORMAT_BY_REMOTE_LIBRARY: dict[str, AiModelFormat] = {
    "azure-speech": AiModelFormat.AZURE_SPEECH,
    "azure-foundry": AiModelFormat.AZURE_FOUNDRY,
    "sarvam": AiModelFormat.SARVAM,
    "openai": AiModelFormat.OPENAI,
    "vllm": AiModelFormat.VLLM,
    "openai-compatible": AiModelFormat.OPENAI_COMPATIBLE,
}


def remote_engine_format(library_name: str | None) -> AiModelFormat | None:
    """The engine a remote serving library runs as, or ``None`` for a library that loads weights."""
    return _ENGINE_FORMAT_BY_REMOTE_LIBRARY.get((library_name or "").strip())


def is_library_selected(model_config: Any) -> bool:
    """Whether the row's loader must be picked by ``loader_for`` (library) not by ``format``."""
    return served_engine_format(model_config) is not None

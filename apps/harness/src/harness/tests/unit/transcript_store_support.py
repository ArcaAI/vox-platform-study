"""Shared hermetic seam for the ``document:start`` transcript claim-check (TASK-1107).

``start_document`` now writes the transcript to the claim-check store BEFORE it starts the
workflow, so every test that POSTs a transcript needs a store that is not the process-local
``memory`` backend (which the start path refuses by design) and not a live MinIO. This module
installs one: ``HARNESS_CLAIM_CHECK_STORE=s3`` for the Settings the test builds, and an
:class:`InMemoryBlobStore` behind the ``open_store`` seam of ``harness.api.endpoints.internal``.
"""

from __future__ import annotations

import pytest

from harness.api.endpoints import internal
from harness.core.config import ClaimCheckConfig
from harness.temporal.claim_check import (
    ClaimCheckLocation,
    InMemoryBlobStore,
    resolve_claim_check_location,
)


def install_transcript_store(monkeypatch: pytest.MonkeyPatch) -> InMemoryBlobStore:
    """Route the start path's claim-check writes to a fresh in-memory fake; return it."""
    store = InMemoryBlobStore()
    monkeypatch.setenv("HARNESS_CLAIM_CHECK_STORE", "s3")

    async def _open(cc: ClaimCheckConfig, ref=None) -> tuple[InMemoryBlobStore, ClaimCheckLocation]:
        return store, resolve_claim_check_location(None, cc)

    monkeypatch.setattr(internal, "open_store", _open)
    return store

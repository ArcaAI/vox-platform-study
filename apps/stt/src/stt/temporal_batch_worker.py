"""Entrypoint of the batch-STT Temporal worker (TASK-1184 W5).

    python -m stt.temporal_batch_worker

It lives OUTSIDE ``stt.transcription`` on purpose. Importing that package declares the
Dramatiq ``transcribe_file`` actor, and with no broker set Dramatiq would build a default
Redis broker. This process consumes nothing from Dramatiq, so it installs an in-memory
``StubBroker`` first. The batch Redis broker (``core/messaging/broker.py``) is never
constructed here.
"""

from __future__ import annotations

import dramatiq
from dramatiq.brokers.stub import StubBroker


def main() -> None:
    dramatiq.set_broker(StubBroker())
    from stt.transcription.temporal.worker import main as run_worker

    run_worker()


if __name__ == "__main__":
    main()

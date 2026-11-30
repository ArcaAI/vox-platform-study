"""Batch transcription on Temporal (TASK-1184 W5), behind ``stt.batch.engine = temporal``.

The Dramatiq actor (`workers/transcribe_file.py`) stays the default engine until the
flag flips. Both run the same job body (``_transcribe_file_impl``).

- ``models``     — claim-check payloads and constants (task queue ``stt-batch-<pool>``)
- ``workflows``  — ``BatchTranscriptionWorkflow`` (deterministic)
- ``activities`` — ``transcribe_audio`` (heartbeat checkpoints, cancellation) and the
  timeouts local activity
- ``client``     — the data converter (payload codec) and the Temporal connection
- ``payload_codec`` — the encrypting envelope codec interface
- ``worker``     — the separate worker process (``python -m stt.transcription.temporal.worker``)

Submodules are not imported here, so importing the package never pulls ``temporalio``
into the Dramatiq worker or the FastAPI app.
"""

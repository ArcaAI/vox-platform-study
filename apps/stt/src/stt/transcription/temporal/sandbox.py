"""The workflow runner every batch worker, test and replayer uses.

``stt.transcription``'s package ``__init__`` imports the whole batch stack (numpy, the
batch service, the Dramatiq actor). Temporal's sandbox re-imports every non-passthrough
module on EVERY workflow run, so without this the first workflow task fails with
``cannot load module more than once per process`` (numpy), and a working import would
still cost a full batch-stack import per workflow task.

So the ``stt`` package is passed through. The cost: the sandbox's import-time checks do
not cover ``workflows.py``. Determinism of that file is held instead by keeping it free
of I/O, clock and settings reads (its docstring) and by the replay test.
"""

from __future__ import annotations

from temporalio.worker.workflow_sandbox import SandboxedWorkflowRunner, SandboxRestrictions

PASSTHROUGH_MODULES: tuple[str, ...] = ("stt", "hope_obs", "hope_env", "hope_otel")


def batch_workflow_runner() -> SandboxedWorkflowRunner:
    return SandboxedWorkflowRunner(
        restrictions=SandboxRestrictions.default.with_passthrough_modules(*PASSTHROUGH_MODULES)
    )

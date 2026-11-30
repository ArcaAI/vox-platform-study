"""Vault transit data-key client (TASK-1108): now ``hope_env.vault_transit``.

TASK-1184 W5 moved the client into ``packages/py-env`` so the batch-STT worker reuses the
same AppRole + transit implementation instead of a second copy. This module keeps the
harness import path working.
"""

from hope_env.vault_transit import VaultTransitClient, VaultTransitError

__all__ = ["VaultTransitClient", "VaultTransitError"]

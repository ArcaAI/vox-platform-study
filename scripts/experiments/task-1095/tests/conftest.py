"""Make the rig's modules importable from its own directory (no package install)."""

from __future__ import annotations

import sys
from pathlib import Path

RIG = Path(__file__).resolve().parent.parent
if str(RIG) not in sys.path:
    sys.path.insert(0, str(RIG))

"""PHI-free descriptors of transcript text for log lines.

Transcript text is PHI and is never logged. A log line that needs to say
"these two texts differ" carries these fields instead: length, token count, a short
hash (to correlate, not to reverse) and the share of Latin letters (script drift).
"""

from __future__ import annotations

import hashlib
from typing import Any


def text_log_fields(prefix: str, text: str | None) -> dict[str, Any]:
    value = text or ""
    letters = [ch for ch in value if ch.isalpha()]
    latin = sum(1 for ch in letters if ch.isascii())
    return {
        f"{prefix}_chars": len(value),
        f"{prefix}_tokens": len(value.split()),
        f"{prefix}_sha8": hashlib.sha256(value.encode("utf-8")).hexdigest()[:8],
        f"{prefix}_latin_ratio": round(latin / len(letters), 2) if letters else 0.0,
    }

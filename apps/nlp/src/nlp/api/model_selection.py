"""The one refusal for a request that names no model (TASK-1188 P2-OD-5).

`apps/nlp` names no model of its own: the gateway resolves the selection
(AiRoutingPolicy -> AiModel) and sends it on every classify / diagnosis / guard
request. A request without one is a CALLER bug, so it is a 400 with a stable
code - never a 503 (which reads as "retry later") and never a substituted default.
"""

from fastapi import HTTPException

MODEL_REQUIRED = "MODEL_REQUIRED"


def model_required(what: str) -> HTTPException:
    return HTTPException(
        status_code=400,
        detail={
            "code": MODEL_REQUIRED,
            "message": (
                f"{what} request names no model. apps/nlp names no model of its own - "
                "the caller resolves it from AiRoutingPolicy."
            ),
        },
    )

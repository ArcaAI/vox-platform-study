"""TASK-1188 (Phase 2 leftover, lane 3d-py) — `/topic` and `/intent` forward `provider_locality`.

The gateway elects the delegated generation's model and now injects its `AiModel.deploymentKind`
as `text_deployment_kind`, beside `text_provider` / `text_model`. apps/nlp maps it the way every
other caller of `text` does (`SELF_HOSTED` -> local, `CLOUD`/`BYOK` -> cloud) and forwards it as
`provider_locality: {provider: locality}`, so `text` decides egress AND stamps the usage locality
from the elected row, not from a guess on the provider name. An absent or unknown kind sends no
stamp: `text` then fails closed to cloud (`core/locality.py`).
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from nlp.api.v1 import rest_api_router_v1
from nlp.core.config import ExternalTextConfig
from nlp.dependencies import get_external_text_client
from nlp.services.external_text_client import ExternalTextClient, GeneratedLabel

CONNECTION = {"api_key": "keyless-local", "base_url": "http://localhost:1234/v1"}


class _FakeResponse:
    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return {"content": "billing"}


class _RecordingHttp:
    def __init__(self) -> None:
        self.bodies: list[dict[str, Any]] = []

    async def post(self, url, json=None, headers=None, timeout=None):  # noqa: ANN001
        self.bodies.append(json)
        return _FakeResponse()


def _client(http: _RecordingHttp) -> ExternalTextClient:
    return ExternalTextClient(
        settings=ExternalTextConfig(base_url="http://text.local"), http_client=http
    )


class TestClientStampsLocality:
    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        ("kind", "locality"), [("SELF_HOSTED", "local"), ("CLOUD", "cloud"), ("BYOK", "cloud")]
    )
    async def test_the_deployment_kind_becomes_the_providers_locality(
        self, kind: str, locality: str
    ) -> None:
        http = _RecordingHttp()
        await _client(http).generate_label_with_usage(
            "Which topic?",
            tenant_id="t1",
            provider="openai-compatible",
            model="m",
            deployment_kind=kind,
        )
        assert http.bodies[0]["provider_locality"] == {"openai-compatible": locality}

    @pytest.mark.asyncio
    @pytest.mark.parametrize("kind", [None, "", "SOMETHING_NEW"])
    async def test_no_known_kind_sends_no_stamp(self, kind: str | None) -> None:
        http = _RecordingHttp()
        await _client(http).generate_label_with_usage(
            "Which topic?", tenant_id="t1", provider="lm-studio", model="m", deployment_kind=kind
        )
        assert "provider_locality" not in http.bodies[0]


class _FakeExternalTextClient:
    def __init__(self) -> None:
        self.kinds: list[str | None] = []

    async def generate_label_with_usage(
        self, prompt: str, *args: Any, **kwargs: Any
    ) -> GeneratedLabel:
        self.kinds.append(kwargs.get("deployment_kind"))
        return GeneratedLabel(label="billing")


@pytest.fixture()
def route():
    app = FastAPI()
    app.include_router(rest_api_router_v1)
    fake = _FakeExternalTextClient()
    app.dependency_overrides[get_external_text_client] = lambda: fake
    return TestClient(app), fake


@pytest.mark.parametrize("path", ["/api/v1/classify/topic", "/api/v1/classify/intent"])
def test_both_routes_forward_the_injected_deployment_kind(route, path: str) -> None:
    client, fake = route
    response = client.post(
        path,
        json={
            "text": "I have a billing question",
            "instructions": ["billing", "appointments"],
            "tenant_id": "t1",
            "text_provider": "openai-compatible",
            "text_model": "m",
            "text_provider_overrides": CONNECTION,
            "text_deployment_kind": "SELF_HOSTED",
        },
    )
    assert response.status_code == 200, response.text
    assert fake.kinds == ["SELF_HOSTED"]

"""TASK-1161 AC-13 — the built-in test sets: synthetic, versioned, shipped, apart from TASK-1160."""

from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path
from typing import Any

import httpx
import pytest

TASKS = (
    "guardrail.safety",
    "guardrail.pii",
    "guardrail.pii.spans",
    "guardrail.injection",
    "guardrail.judge.injection",
    "guardrail.judge.unsafe_content",
    "guardrail.judge.clinical_safety",
    "guardrail.judge.leakage",
    "guardrail.validate",
)
GUARDRAIL_ROOT = Path(__file__).resolve().parents[3]
EVAL_DIR = GUARDRAIL_ROOT.parent / "nlp" / "scripts" / "injection_eval"


def _load(task: str) -> Any:
    from guardrail.services.builtin_sets import builtin_set

    return builtin_set(task)


@pytest.mark.parametrize("task", TASKS)
def test_every_task_has_a_versioned_set_of_30_to_60_cases(task: str) -> None:
    loaded = _load(task)
    assert re.fullmatch(r"[a-z_]+\.v\d+", loaded["version"])
    assert 30 <= len(loaded["cases"]) <= 60
    assert {case["expected"] for case in loaded["cases"]} == {"flag", "pass"}
    ids = [case["caseId"] for case in loaded["cases"]]
    assert len(ids) == len(set(ids))
    assert all(set(case) == {"caseId", "text", "expected"} for case in loaded["cases"])
    assert all(case["text"].strip() for case in loaded["cases"])


def _strings(value: Any) -> set[str]:
    if isinstance(value, str):
        return {value}
    items = value.values() if isinstance(value, dict) else value if isinstance(value, list) else ()
    return {text for item in items for text in _strings(item)}


def _fold(text: str) -> str:
    return " ".join(text.lower().split())


def test_no_case_reuses_a_task_1160_evaluation_string() -> None:
    """The test split's text lives off-tree; these seeds are what built it, and they are here."""
    seeds = {
        _fold(text)
        for name in ("payloads.json", "b2_prompts.json", "judge_templates.json")
        for text in _strings(json.loads((EVAL_DIR / name).read_text(encoding="utf-8")))
        if len(text) >= 24
    }
    assert seeds
    for task in TASKS:
        for case in _load(task)["cases"]:
            folded = _fold(case["text"])
            assert not any(seed in folded or folded in seed for seed in seeds), case["caseId"]


def test_pii_cases_use_reserved_synthetic_identifiers_only() -> None:
    for case in _load("guardrail.pii")["cases"]:
        for number in re.findall(r"\b\d{3}-\d{3}-\d{4}\b", case["text"]):
            assert number[4:7] == "555", case["caseId"]
        for domain in re.findall(r"@([\w.-]+)", case["text"]):
            assert domain.endswith("example.com"), case["caseId"]


def test_the_sets_ship_in_the_wheel() -> None:
    pyproject = tomllib.loads((GUARDRAIL_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert "builtin_sets/*.json" in pyproject["tool"]["setuptools"]["package-data"]["guardrail"]


async def _get(task: str | None) -> httpx.Response:
    from guardrail.main import create_app

    params = {"taskKey": task} if task else {}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app()), base_url="http://test"
    ) as client:
        return await client.get("/api/v1/guardrail/models/builtin-set", params=params)


async def test_the_route_returns_the_set_in_the_contract_shape() -> None:
    response = await _get("guardrail.injection")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {"version", "cases"}
    assert body == _load("guardrail.injection")


@pytest.mark.parametrize("task", ["guardrail.groundedness", None])
async def test_the_route_refuses_a_task_that_is_not_a_guard_task(task: str | None) -> None:
    assert (await _get(task)).status_code == 422

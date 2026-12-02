"""TASK-1095 offline note-plan runner (research rig — changes no production behaviour).

Executes a captured NotePlan IN-PROCESS through the harness's own
``harness.services.note_plan.executor.execute_plan`` (same calls, post-pass, coverage and repair
as the ``execute_note_plan`` activity), with every model call sent straight to LM Studio through
apps/text's own ``LMStudioProvider`` (same wire: json_schema response format, reasoning OFF +
``enable_thinking: false``, the reasoning-budget retry). The model id is OVERRIDDEN per run.

Variants:
  baseline                      — production behaviour.
  ledger_first                  — ``execute_plan(..., ledger_first=True)`` (TASK-1095 Exp B). Passed
                                  as a kwarg when the executor accepts it, else as a NotePlanV1
                                  field ``ledger_first`` when the model has one, else IGNORED (the
                                  record says which: ``variant_applied``).
  ledger_first_plus_negations   — as ledger_first, on a plan whose ``encounter_ledger`` block is
                                  first enriched with ``negation`` rows (the captured plans carry
                                  none): inputs/negations/<id>.json (DB-extracted, see
                                  extract_negations.py) when present, else the ORACLE file
                                  ground_truth/oracle_negations.json (``negations_source``).

Refuses to call a model LM Studio has not loaded (a call would JIT-load it): load models first.

    ~/miniconda3/envs/arcaenv/bin/python run.py --models gemma-4-e2b-it-qat \\
        --variants baseline,ledger_first --inputs all --repeats 3 --out out/matrix-1
"""

from __future__ import annotations

import argparse
import asyncio
import copy
import inspect
import json
import sys
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

RIG = Path(__file__).resolve().parent
DEFAULT_TREE = RIG.parents[2]
PY_PACKAGES = (
    "py-env",
    "py-runtime-models",
    "py-workflow-contract",
    "py-async-contract",
    "py-obs",
    "py-otel",
)
VARIANTS = ("baseline", "ledger_first", "ledger_first_plus_negations")
#: The finalize agents' generation parameters (ArcaAI ``arcaai-bren-summary-*`` /
#: ``casenote-finalization``: temperature 0, reasoning disabled, top_p unset).
AGENT_TEMPERATURE = 0.0
_HARNESS: SimpleNamespace | None = None


class ModelNotLoaded(RuntimeError):
    """The requested model is not loaded in LM Studio (calling it would JIT-load it)."""


# ---------------------------------------------------------------------------------------------
# Source tree + offline harness
# ---------------------------------------------------------------------------------------------


def bootstrap_tree(tree: Path) -> SimpleNamespace:
    """Import harness + text from ``tree`` (never the conda env's editable primary checkout)."""
    global _HARNESS
    tree = tree.resolve()
    if _HARNESS is not None:
        if _HARNESS.tree != tree:
            raise RuntimeError(f"harness already imported from {_HARNESS.tree}, not {tree}")
        return _HARNESS
    paths = [tree / "apps/harness/src", tree / "apps/text/src"]
    paths += [tree / "packages" / p / "src" for p in PY_PACKAGES]
    for p in reversed(paths):
        sys.path.insert(0, str(p))
    import harness
    import text

    for mod in (harness, text):
        if not Path(mod.__file__).resolve().is_relative_to(tree):
            raise RuntimeError(f"{mod.__name__} resolved outside {tree}: {mod.__file__}")
    from harness.services.api_client import NotePlanEnvelope
    from harness.services.note_plan import executor, models, regen_sampling

    async def _offline(key: str) -> Any:
        # No control plane offline: every platform-setting read fails, which the harness treats
        # as "unset" (the regression guard stays ON, sampling stays the agent's own).
        raise RuntimeError(f"offline rig: platform setting {key} not readable")

    regen_sampling._platform_setting = _offline
    _HARNESS = SimpleNamespace(
        tree=tree, executor=executor, models=models, NotePlanEnvelope=NotePlanEnvelope
    )
    return _HARNESS


def ledger_flag_mechanism(execute_plan: Any, plan_cls: Any) -> str:
    if "ledger_first" in inspect.signature(execute_plan).parameters:
        return "kwarg"
    if "ledger_first" in (getattr(plan_cls, "model_fields", None) or {}):
        return "plan_field"
    return "ignored"


def load_manifest() -> dict[str, dict[str, Any]]:
    data = json.loads((RIG / "inputs" / "manifest.json").read_text(encoding="utf-8"))
    return {item["id"]: item for item in data["inputs"]}


# ---------------------------------------------------------------------------------------------
# Negation enrichment (ledger_first_plus_negations)
# ---------------------------------------------------------------------------------------------


def negation_facts(entry: dict[str, Any], prefer: str = "auto") -> tuple[list[dict[str, Any]], str]:
    """``(facts, source)`` — DB-extracted when available (``prefer`` auto|db), else the oracle."""
    db_file = RIG / "inputs" / "negations" / f"{entry['id']}.json"
    if prefer in ("auto", "db") and db_file.exists():
        return json.loads(db_file.read_text(encoding="utf-8"))["facts"], "db"
    if prefer == "db":
        raise FileNotFoundError(f"{db_file} not extracted (run extract_negations.py)")
    oracle = json.loads((RIG / "ground_truth" / "oracle_negations.json").read_text("utf-8"))
    return oracle["new_visit" if entry["visit"] == "new-visit" else "revisit"], "oracle"


def enrich_negations(envelope: dict[str, Any], facts: list[dict[str, Any]]) -> dict[str, Any]:
    """A copy of ``envelope`` whose ``encounter_ledger`` block also lists ``facts`` as rows."""
    out = copy.deepcopy(envelope)
    rows = [
        f"{f['factId']} negation: {f['statement']} [{', '.join(f['citations'])}]" for f in facts
    ]
    for block in out["plan"]["blocks"]:
        if block["role"] == "encounter_ledger":
            lines = block["content"].splitlines()
            last_fact = max(
                (i for i, ln in enumerate(lines) if ln.startswith("E") and "-F" in ln.split()[0]),
                default=len(lines) - 1,
            )
            block["content"] = "\n".join(lines[: last_fact + 1] + rows + lines[last_fact + 1 :])
            break
    return out


# ---------------------------------------------------------------------------------------------
# Generators
# ---------------------------------------------------------------------------------------------


def lmstudio_listing(base_url: str) -> dict[str, Any]:
    root = base_url.rstrip("/").removesuffix("/v1")
    with urllib.request.urlopen(f"{root}/api/v1/models", timeout=10) as resp:
        return json.loads(resp.read())


def assert_model_loaded(listing: dict[str, Any], model: str) -> None:
    for m in listing.get("models", []):
        if m.get("key") == model:
            if m.get("loaded_instances"):
                return
            raise ModelNotLoaded(f"{model} is not loaded in LM Studio (calling it would JIT-load)")
    raise ModelNotLoaded(f"{model} is unknown to LM Studio")


def lmstudio_generate(
    model: str, *, base_url: str, temperature: float | None, top_p: float | None, timeout_s: int
) -> Any:
    from harness.services.note_plan.executor import NoteCallResult
    from pydantic import SecretStr
    from text.models.requests import (
        GenerateRequest,
        ProviderOverride,
        ReasoningPosture,
        ResponseFormat,
    )
    from text.providers.lmstudio import LMStudioProvider

    provider = LMStudioProvider()
    provider.apply_timeout(timeout_s)
    connection = ProviderOverride(base_url=base_url, api_key=SecretStr("not-needed"))

    async def _generate(request: Any) -> Any:
        req = GenerateRequest(
            prompt=request.user,
            system_prompt=request.system,
            provider="lm-studio",
            model=model,
            temperature=temperature,
            top_p=top_p,
            max_tokens=request.max_tokens,
            response_format=ResponseFormat(**request.response_format)
            if request.response_format
            else None,
            provider_overrides={"lm-studio": connection},
            reasoning=ReasoningPosture(enabled=False),
        )
        content, reasoning, stats = await provider.generate(req)
        usage = {
            "prompt_tokens": stats.prompt_tokens,
            "completion_tokens": stats.predicted_tokens,
            "total_tokens": stats.total_tokens,
            "reasoning_chars": len(reasoning or ""),
        }
        return NoteCallResult(
            content=content,
            stats={"total_ms": stats.total_ms, "tokens_per_second": stats.tokens_per_second},
            provider="lm-studio",
            model=stats.model or model,
            usage=usage,
            stop_reason=stats.stop_reason,
        )

    return _generate


def canned_generate(path: Path) -> Any:
    """A fixed answer for every call (offline dry runs / tests): a ``{section_key: text}`` JSON.
    Each call gets only the keys it asked for."""
    from harness.services.note_plan.executor import NoteCallResult

    answer = json.loads(Path(path).read_text(encoding="utf-8"))

    async def _generate(request: Any) -> Any:
        body = {k: answer.get(k, "Not discussed") for k in request.section_keys}
        return NoteCallResult(
            content=json.dumps(body), provider="canned", model="canned", stop_reason="stop"
        )

    return _generate


# ---------------------------------------------------------------------------------------------
# One run
# ---------------------------------------------------------------------------------------------


async def run_one(
    harness: SimpleNamespace,
    entry: dict[str, Any],
    envelope: dict[str, Any],
    *,
    generate: Any,
    variant: str = "baseline",
    negations: str = "auto",
) -> dict[str, Any]:
    import score as scorer

    if variant not in VARIANTS:
        raise ValueError(f"unknown variant {variant}")
    ex = harness.executor
    negations_source = None
    if variant == "ledger_first_plus_negations":
        facts, negations_source = negation_facts(entry, negations)
        envelope = enrich_negations(envelope, facts)
    env = harness.NotePlanEnvelope.from_wire(envelope)
    plan = env.plan
    kwargs: dict[str, Any] = {}
    applied = "baseline"
    if variant != "baseline":
        applied = ledger_flag_mechanism(ex.execute_plan, type(plan))
        if applied == "kwarg":
            kwargs["ledger_first"] = True
        elif applied == "plan_field":
            plan = plan.model_copy(update={"ledger_first": True})

    calls: list[dict[str, Any]] = []

    async def logged(request: Any) -> Any:
        entry_ = {
            "call_id": request.call_id,
            "kind": request.kind,
            "retry": request.retry,
            "max_tokens": request.max_tokens,
            "sections": len(request.section_keys),
            "started_at": datetime.now(UTC).isoformat(),
        }
        began = time.monotonic()
        try:
            result = await generate(request)
            entry_.update(
                usage=result.usage,
                stop_reason=result.stop_reason,
                model=result.model,
                error=None,
                content=result.content,  # the model's own text, before merge / post-pass
            )
            return result
        except Exception as exc:
            entry_["error"] = f"{type(exc).__name__}: {exc}"
            raise
        finally:
            entry_["latency_ms"] = round((time.monotonic() - began) * 1000)
            calls.append(entry_)

    previous = env.previous_sections if entry.get("kind") == "regenerate" else None
    began = time.monotonic()
    error = None
    execution = None
    try:
        execution = await ex.execute_plan(
            plan,
            system=plan.system,
            user_prefix=ex.render_user_prefix(plan),
            generate=logged,
            preserved_sections=env.preserved_sections,
            prime_shared_prefix=True,
            previous_sections=previous,
            **kwargs,
        )
    except Exception as exc:  # noqa: BLE001 — recorded; a failed note scores as no note
        error = f"{type(exc).__name__}: {exc}"
    wall_ms = round((time.monotonic() - began) * 1000)
    note = execution.document["case_note"] if execution else ""
    record: dict[str, Any] = {
        "input": entry["id"],
        "variant": variant,
        "variant_applied": applied,
        "negations_source": negations_source,
        "error": error,
        "wall_ms": wall_ms,
        "calls": calls,
        "tokens": {
            "prompt": sum((c.get("usage") or {}).get("prompt_tokens", 0) for c in calls),
            "completion": sum((c.get("usage") or {}).get("completion_tokens", 0) for c in calls),
        },
        "note": note,
        "coverage": execution.coverage.to_wire() if execution else None,
        "failed_section_keys": list(execution.failed_section_keys) if execution else [],
        "repair_skipped": execution.repair_skipped if execution else None,
        "ledger_first": getattr(execution, "ledger_first", None) if execution else None,
    }
    record["score"] = (
        scorer.score_envelope_note(envelope, note, encounter=entry["scriptEncounter"])
        if note
        else {"aggregate": 0.0, "criteria": {}, "error": "no note"}
    )
    return record


# ---------------------------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------------------------


def _slug(model: str) -> str:
    return model.replace("/", "_").replace("@", "_")


async def _matrix(args: argparse.Namespace) -> int:
    harness = bootstrap_tree(Path(args.harness_tree))
    manifest = load_manifest()
    ids = list(manifest) if args.inputs == "all" else args.inputs.split(",")
    variants = args.variants.split(",")
    models = args.models.split(",")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.generator == "lmstudio" and not args.allow_jit_load:
        listing = lmstudio_listing(args.base_url)
        for model in models:
            assert_model_loaded(listing, model)
    index = out / "runs.jsonl"
    for model in models:
        if args.generator == "lmstudio":
            generate = lmstudio_generate(
                model,
                base_url=args.base_url,
                temperature=args.temperature,
                top_p=args.top_p,
                timeout_s=args.timeout,
            )
        else:
            generate = canned_generate(Path(args.generator.split(":", 1)[1]))
        for input_id in ids:
            entry = manifest[input_id]
            envelope = json.loads((RIG / "inputs" / entry["file"]).read_text(encoding="utf-8"))
            for variant in variants:
                for rep in range(1, args.repeats + 1):
                    target = out / input_id / _slug(model) / variant / f"r{rep}"
                    if target.with_suffix(".json").exists() and not args.overwrite:
                        print(f"skip {target} (exists)")
                        continue
                    record = await run_one(
                        harness,
                        entry,
                        envelope,
                        generate=generate,
                        variant=variant,
                        negations=args.negations,
                    )
                    record.update(
                        model=model,
                        repeat=rep,
                        temperature=args.temperature,
                        top_p=args.top_p,
                        harness_tree=str(harness.tree),
                        finished_at=datetime.now(UTC).isoformat(),
                    )
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.with_suffix(".json").write_text(
                        json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8"
                    )
                    target.with_suffix(".md").write_text(record["note"], encoding="utf-8")
                    row = {
                        "path": str(target.with_suffix(".json").relative_to(out)),
                        "input": input_id,
                        "model": model,
                        "variant": variant,
                        "repeat": rep,
                        "aggregate": record["score"]["aggregate"],
                        "wall_ms": record["wall_ms"],
                        "error": record["error"],
                    }
                    with index.open("a", encoding="utf-8") as fh:
                        fh.write(json.dumps(row) + "\n")
                    print(json.dumps(row))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="TASK-1095 offline note-plan runner")
    ap.add_argument("--models", required=True, help="comma list of LM Studio model ids")
    ap.add_argument("--variants", default="baseline", help=f"comma list of {VARIANTS}")
    ap.add_argument("--inputs", default="all", help="comma list of manifest ids, or 'all'")
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--out", required=True)
    ap.add_argument("--temperature", type=float, default=AGENT_TEMPERATURE)
    ap.add_argument("--top-p", type=float, default=None)
    ap.add_argument("--base-url", default="http://localhost:1234/v1")
    ap.add_argument("--timeout", type=int, default=900, help="per-call timeout, seconds")
    ap.add_argument("--harness-tree", default=str(DEFAULT_TREE))
    ap.add_argument("--negations", choices=["auto", "db", "oracle"], default="auto")
    ap.add_argument(
        "--generator", default="lmstudio", help="lmstudio | canned:<sections.json> (dry run)"
    )
    ap.add_argument("--allow-jit-load", action="store_true", help="skip the model-loaded check")
    ap.add_argument("--overwrite", action="store_true")
    args = ap.parse_args()
    for v in args.variants.split(","):
        if v not in VARIANTS:
            ap.error(f"unknown variant {v}")
    return asyncio.run(_matrix(args))


if __name__ == "__main__":
    sys.path.insert(0, str(RIG))
    raise SystemExit(main())

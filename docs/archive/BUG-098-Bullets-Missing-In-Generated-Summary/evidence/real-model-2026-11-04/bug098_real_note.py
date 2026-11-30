"""BUG-098 one-off: run execute_plan on synthetic HEME data against LM Studio (or a stub)."""

import asyncio
import json
import re
import sys
import time
from pathlib import Path

import httpx

from harness.services.note_plan import executor as ex
from harness.services.note_plan.models import NotePlanV1

ROOT = Path("/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2")
OUT = Path(__file__).parent / "bug098-out"
MODEL = "gemma-4-e2b-it-qat"
STUB = "--stub" in sys.argv
UUID = "0199a000-0000-7000-8000-%012d"


def seeded(name: str) -> list:
    text = (
        ROOT / "packages/database/src/prisma/db_main/seed/30-arcaai-uat-content.generated.ts"
    ).read_text()
    tail = text[text.index(f"export const {name}") :]
    return json.JSONDecoder().raw_decode(tail[tail.index("[") :])[0]


def note_content_rule() -> str:
    src = (
        ROOT / "packages/applications/src/services/consultation/note-composition"
        "/note-input-composer.service.ts"
    ).read_text()
    tail = src[src.index("export const NOTE_CONTENT_RULE") :]
    body = tail[: tail.index(";\n\n")]
    lines = [ln.strip() for ln in body.splitlines()[1:] if not ln.strip().startswith("//")]
    return " ".join(eval(ln.rstrip("+ ").strip()) for ln in lines)


def build_plan() -> NotePlanV1:
    case = json.loads(
        (
            ROOT / "docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/testdata/HEME.json"
        ).read_text()
    )
    assert case["synthetic"] is True
    template = next(t for t in seeded("ARCAAI_UAT_DOCUMENT_TEMPLATES") if t["slug"] == "uat_heme_new_visit")
    prompt = next(
        p for p in seeded("ARCAAI_UAT_PROMPT_TEMPLATES") if p["agentSlug"] == "uat-heme-summary-new"
    ) if False else next(
        p
        for p in seeded("ARCAAI_UAT_PROMPT_TEMPLATES")
        if p["name"] == "UAT Hematology – Summary (New / Referral)"
    )

    source_ids, blocks, encounters, seq = {}, [], [], 0
    notes = sorted(case["previous_case_notes"], key=lambda n: n["date"], reverse=True)[:3]
    for i, note in enumerate(reversed(notes), 1):
        blocks.append(
            {
                "key": f"history_{i}",
                "role": "pre_summary",
                "label": f"History (not this consultation): clinic note {note['date']}",
                "content": note["text"],
                "tokens": len(note["text"]) // 2,
            }
        )

    rows = []
    for i, r in enumerate(case["investigations"]["results"], 1):
        label = f"R{i}"
        rows.append(f"[{label}] {r['name']} {r['value']} {r['unit']} ({r['collectedAt']})")
        source_ids[label] = {"id": UUID % (1000 + i), "v": 1, "kind": "result"}
    blocks.append(
        {"key": "results", "role": "results", "label": "Results", "content": "\n".join(rows),
         "tokens": len("\n".join(rows)) // 2}
    )

    for e, encounter in enumerate(case["encounters_new_visit"], 1):
        lines = []
        start = seq
        for raw in encounter["transcript"].splitlines():
            if ":" not in raw:
                continue
            speaker, text = raw.split(":", 1)
            seq += 1
            lines.append(f"[S{seq} E{e} {speaker.strip()} {(seq * 7) // 60:02d}:{(seq * 7) % 60:02d}] {text.strip()}")
            source_ids[f"S{seq}"] = {"id": UUID % seq, "v": 1, "kind": "segment"}
        content = "\n".join(lines)
        blocks.append(
            {"key": f"encounter_{e}", "role": "encounter_transcript",
             "label": f"Encounter {e} transcript (new-visit)", "content": content,
             "tokens": len(content) // 2}
        )
        encounters.append(
            {"seq": e, "visitType": "new-visit", "segmentCount": seq - start, "rendered": "verbatim"}
        )

    headings = [
        {k: s[k] for k in ("key", "title", "instruction") if k in s}
        | ({"form": "BULLETS"} if s.get("form") == "BULLETS" else {})
        for s in template["shape"]["sections"]
    ]
    titles = ", ".join(h["title"] for h in headings)
    directive = (
        f"Write all sections: {titles}. {note_content_rule()} "
        'A statement taken from a History block is the earlier record: write it as history with '
        'the date of the record it comes from (for example "Earlier record (2026-10-30): …").'
    )
    inputs = sum(b["tokens"] for b in blocks) + len(prompt["content"]) // 2
    return NotePlanV1.model_validate(
        {
            "schema": "hope.note_plan.v1",
            "planId": UUID % 9001,
            "consultationId": UUID % 9002,
            "tenantId": UUID % 9003,
            "inputDigest": "sha256:" + "1" * 64,
            "mode": "final",
            "model": {"slug": "lms-gemma-4-e2b-it-qat", "wireModelId": MODEL, "provider": "lmstudio",
                      "contextWindow": 32768},
            "budget": {"contextWindow": 32768, "singlePassRatio": 0.6, "safetyTokens": 512,
                       "inputTokens": inputs,
                       "tokenizer": {"mode": "estimate", "id": "bytes/2"},
                       "strategy": "single_pass", "reductions": []},
            "sources": {"encounters": encounters, "results": [], "attachmentTranscripts": [],
                        "draft": None, "preSummary": None},
            "system": prompt["content"],
            "blocks": blocks,
            "headings": headings,
            "calls": [{"callId": "c1", "sectionKeys": [h["key"] for h in headings],
                       "directive": directive, "maxTokens": 4096, "promptTokens": inputs}],
            "coverage": {"criticalFacts": [], "sourceIds": source_ids, "repairPasses": 0},
        }
    )


async def main() -> None:
    OUT.mkdir(exist_ok=True)
    plan = build_plan()
    print("sections", len(plan.headings), "bullets",
          sum(h.form == "BULLETS" for h in plan.headings), "est_input_tokens", plan.budget.input_tokens)

    captured: dict = {}
    real_format = ex.format_bullet_sections

    def capture(p, generated, written):
        before = dict(generated)
        changed = real_format(p, generated, written)
        captured["before"], captured["changed"] = before, dict(changed)
        return changed

    ex.format_bullet_sections = capture

    async with httpx.AsyncClient(timeout=1500) as client:

        async def generate(req):
            if STUB:
                body = {k: f"First point [S1]. Second point; third point [S2]." for k in req.section_keys}
                return ex.NoteCallResult(content=json.dumps(body), stop_reason="stop", model="stub")
            started = time.monotonic()
            res = await client.post(
                "http://localhost:1234/v1/chat/completions",
                json={
                    "model": MODEL,
                    "messages": [
                        *([{"role": "system", "content": req.system}] if req.system else []),
                        {"role": "user", "content": req.user},
                    ],
                    "max_tokens": req.max_tokens,
                    "temperature": 0.2,
                    "response_format": req.response_format,
                },
            )
            res.raise_for_status()
            data = res.json()
            choice = data["choices"][0]
            print("call", req.call_id, "secs", round(time.monotonic() - started),
                  "finish", choice["finish_reason"], "usage", data.get("usage"), flush=True)
            (OUT / f"raw-{req.call_id}-{req.retry}.json").write_text(choice["message"]["content"])
            return ex.NoteCallResult(
                content=choice["message"]["content"], stop_reason=choice["finish_reason"],
                model=MODEL, provider="lmstudio", usage=data.get("usage") or {},
            )

        result = await ex.execute_plan(
            plan, system=plan.system, user_prefix=ex.render_user_prefix(plan), generate=generate,
            max_parallel=1, allow_repair=lambda: False,
        )

    (OUT / "final.json").write_text(json.dumps(result.document, indent=2, ensure_ascii=False))
    (OUT / "formatter.json").write_text(json.dumps(captured, indent=2, ensure_ascii=False))
    (OUT / "request-sample.txt").write_text(plan.calls[0].directive)

    words = lambda s: re.findall(r"\S+", re.sub(r"(?m)^\s*-\s+|Earlier record \([^)]*\):", " ", s))
    print("coverage", result.coverage.status, "gaps", len(result.coverage.gaps))
    print("failed", result.failed_section_keys)
    print("formatter changed", sorted(captured.get("changed", {})))
    for key, after in captured.get("changed", {}).items():
        same = sorted(words(captured["before"].get(key, ""))) == sorted(words(after))
        print(" ", key, "same_words", same)
    print("=" * 60)
    print(result.document["case_note"] if isinstance(result.document.get("case_note"), str)
          else json.dumps(result.document.get("case_note"), indent=2, ensure_ascii=False))


asyncio.run(main())

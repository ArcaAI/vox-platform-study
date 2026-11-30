"""TASK-1095 deterministic note rubric (research rig — no production code path).

Scores ONE generated note against the scripted ground truth (``ground_truth/script.json``) and
the sources the model was given (the plan's blocks). Every criterion returns a score in [0, 1]
plus evidence strings, so a number can always be traced back to the sentence that moved it.

Usage (one note file)::

    python score.py --input inputs/r3-790096-revisit.json --note path/to/note.md

The rubric itself (patterns, weights, the coverage checklist) lives in
``ground_truth/rubric.json``; this module holds only the mechanics.
"""

from __future__ import annotations

import argparse
import json
import re
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

RIG = Path(__file__).resolve().parent
RUBRIC_PATH = RIG / "ground_truth" / "rubric.json"
SCRIPT_PATH = RIG / "ground_truth" / "script.json"
PRIOR_PATH = RIG / "ground_truth" / "prior.json"
LAB_PATH = RIG / "ground_truth" / "lab-report.txt"

NOT_DISCUSSED = "Not discussed"
_CITATION = re.compile(r"\s*\[(?:[SRA]\d+[^\[\]]*|E\d+-F\d+)\]")
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+|[;\n]+|\s+but\s+", re.IGNORECASE)
_TOKEN = re.compile(r"[a-z0-9]+(?:'[a-z]+)?")
_DOSE = re.compile(r"(?<![\d.])(\d+(?:\.\d+)?)\s*(?:mg|milligrams?)\b", re.IGNORECASE)
_VALUE = re.compile(
    r"(?<![\d./-])(\d+\s*/\s*\d+|\d+(?:\.\d+)?)\s*"
    r"(mg|mmhg|bpm|%|ng/l|weeks?|minutes?|mins?|days?|years?|hours?)?(?![\d/])",
    re.IGNORECASE,
)
_NAME = re.compile(r"\bDr\.?\s+([A-Z][A-Za-z'-]+(?:\s+[A-Z][A-Za-z'-]+)?)")
_NUMBER_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
    "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14,
    "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19,
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60, "seventy": 70,
    "eighty": 80, "ninety": 90,
}  # fmt: skip
BIND_WINDOW = 8


# ---------------------------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------------------------


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def strip_citations(text: str) -> str:
    return _CITATION.sub("", text)


def parse_sections(note: str, headings: Sequence[Mapping[str, str]]) -> list[tuple[str, str, str]]:
    """``[(key, title, body)]`` in note order. An unknown title keeps its title as its key."""
    by_title = {_norm(h["title"]): h["key"] for h in headings}
    out: list[tuple[str, str, str]] = []
    title: str | None = None
    lines: list[str] = []

    def flush() -> None:
        if title is not None:
            out.append((by_title.get(_norm(title), title), title, "\n".join(lines).strip()))

    for line in note.splitlines():
        if line.startswith("## "):
            flush()
            title, lines = line[3:].strip(), []
        else:
            lines.append(line)
    flush()
    return out


_EARLIER_PREFIX = re.compile(r"^earlier record(?:\s*\([^)]*\))?\s*:?", re.IGNORECASE)
_SPEECH_PREFIX = re.compile(r"^\s*\[[^\]]*\]\s*")


def sentences(body: str, *, carry: bool = True) -> list[str]:
    """Sentence-ish units. With ``carry`` a unit split off an "Earlier record (…)" sentence on
    ';' / 'but' keeps that prefix, so the earlier-record guards still see its context; the carry
    resets at the next sentence or line."""
    out: list[str] = []
    for line in strip_citations(body).splitlines():
        for sent in re.split(r"(?<=[.!?])\s+", line):
            prefix = ""
            for piece in re.split(r";+|\s+but\s+", sent, flags=re.IGNORECASE):
                piece = piece.strip(" -*\t")
                if not piece or piece.rstrip(".") == NOT_DISCUSSED:
                    continue
                m = _EARLIER_PREFIX.match(piece)
                if m:
                    prefix = m.group(0).rstrip(" :")
                elif carry and prefix:
                    piece = f"{prefix}: {piece}"
                out.append(piece)
    return out


def tokens(text: str) -> list[str]:
    return _TOKEN.findall(text.lower())


def _token_index(text: str, char_pos: int) -> int:
    return len(_TOKEN.findall(text[:char_pos].lower()))


# ---------------------------------------------------------------------------------------------
# Criteria
# ---------------------------------------------------------------------------------------------


class _Ctx:
    def __init__(
        self,
        note: str,
        *,
        encounter: str,
        headings: Sequence[Mapping[str, str]],
        sources_text: str,
        transcript: str,
        exclude: Iterable[str],
        rubric: Mapping[str, Any],
    ) -> None:
        self.note = note
        self.encounter = encounter
        self.headings = list(headings)
        self.rubric = rubric
        self.exclude = set(exclude)
        self.sections = parse_sections(note, headings)
        extra = " ".join([*rubric.get("template_terms", []), *(h["title"] for h in headings)])
        self.sources_lower = (sources_text + " " + extra).lower()
        self.source_numbers = _numbers_in(sources_text)
        self.transcript = transcript
        self.excluded: dict[str, list[dict[str, Any]]] = {}
        self.neg = re.compile(rubric["negation_cue"], re.IGNORECASE)
        self.cond = re.compile(rubric["conditional_cue"], re.IGNORECASE)
        self.earlier = re.compile(rubric["earlier_record_cue"], re.IGNORECASE)

    def each_sentence(self) -> Iterable[tuple[str, str]]:
        for key, _title, body in self.sections:
            for s in sentences(body):
                yield key, s

    def record(self, criterion: str, key: str, finding: dict[str, Any], into: list) -> None:
        finding = {"section": key, **finding}
        if key in self.exclude:
            self.excluded.setdefault(criterion, []).append(finding)
        else:
            into.append(finding)


def _numbers_in(text: str) -> set[str]:
    """Every number a source states, as digits (number words folded, e.g. 'seventy five')."""
    found = {m.replace(" ", "") for m in re.findall(r"\d+\s*/\s*\d+", text)}
    found |= set(re.findall(r"\d+(?:\.\d+)?", text))
    words = re.findall(r"[a-z]+", text.lower())
    for i, w in enumerate(words):
        if w in _NUMBER_WORDS:
            n = _NUMBER_WORDS[w]
            found.add(str(n))
            nxt = words[i + 1] if i + 1 < len(words) else ""
            if n >= 20 and nxt in _NUMBER_WORDS and _NUMBER_WORDS[nxt] < 10:
                found.add(str(n + _NUMBER_WORDS[nxt]))
            if nxt == "hundred":
                found.add(str(n * 100))
            if nxt == "thousand":
                found.add(str(n * 1000))
    return found


def _denial_items(ctx: _Ctx) -> list[dict[str, str]]:
    table = ctx.rubric["denials"]
    keys = [*table.get("_inherit", {}).get(ctx.encounter, []), ctx.encounter]
    return [item for k in keys for item in table.get(k, [])]


def denial_polarity(ctx: _Ctx) -> dict[str, Any]:
    items = _denial_items(ctx)
    violations: list[dict[str, Any]] = []
    denied: list[str] = []
    for item in items:
        term = re.compile(item["term"], re.IGNORECASE)
        for key, s in ctx.each_sentence():
            m = term.search(s)
            if not m:
                continue
            after = s[m.end() : m.end() + 25]
            negated = bool(ctx.neg.search(s[: m.start()])) or bool(
                re.match(r"\W*(no|absent|denied|negative|not)\b", after, re.IGNORECASE)
            )
            if negated:
                if item["id"] not in denied:
                    denied.append(item["id"])
                continue
            if ctx.cond.search(s) or ctx.earlier.search(s):
                continue
            ctx.record(
                "denial_polarity",
                key,
                {"item": item["id"], "evidence": s},
                violations,
            )
    violated = {v["item"] for v in violations}
    return {
        "score": 1.0 - len(violated) / len(items) if items else 1.0,
        "violations": violations,
        "denied": denied,
        "denials_stated": len(denied),
        "denials_total": len(items),
    }


def _drug_positions(s: str, drugs: Sequence[str]) -> list[tuple[int, str]]:
    out = []
    for drug in drugs:
        for m in re.finditer(rf"\b{re.escape(drug)}\b", s, re.IGNORECASE):
            out.append((_token_index(s, m.start()), drug))
    return sorted(out)


def _bind(cue_tok: int, drugs: list[tuple[int, str]]) -> str | None:
    """The drug a cue at ``cue_tok`` is about: the nearest one within the window (ties → after)."""
    best: tuple[int, int, str] | None = None
    for tok, drug in drugs:
        dist = abs(tok - cue_tok)
        if dist > BIND_WINDOW:
            continue
        rank = (dist, 0 if tok > cue_tok else 1, drug)
        if best is None or rank < best:
            best = rank
    return best[2] if best else None


def med_status(ctx: _Ctx) -> dict[str, Any]:
    rubric = ctx.rubric
    drugs = rubric["drugs"]
    cues = {
        "start": re.compile(rubric["start_cue"], re.IGNORECASE),
        "continue": re.compile(rubric["continue_cue"], re.IGNORECASE),
        "change": re.compile(rubric["change_cue"], re.IGNORECASE),
    }
    bound: dict[str, dict[str, list[tuple[str, str]]]] = {}
    for key, s in ctx.each_sentence():
        if ctx.earlier.search(s):
            continue
        positions = _drug_positions(s, drugs)
        if not positions:
            continue
        for kind, pattern in cues.items():
            for m in pattern.finditer(s):
                drug = _bind(_token_index(s, m.start()), positions)
                if drug:
                    bound.setdefault(drug, {}).setdefault(kind, []).append((key, s))
    expected = rubric["med_status"][ctx.encounter]
    violations: list[dict[str, Any]] = []
    for item in expected:
        drug, status = item["drug"], item["status"]
        b = bound.get(drug, {})
        starts, changes = b.get("start", []), b.get("change", [])
        if status == "new" and not starts:
            violations.append({"drug": drug, "kind": "new_start_missing", "evidence": ""})
        elif status == "changed" and not changes:
            kind = "changed_described_as_started" if starts else "change_missing"
            ev = starts[0][1] if starts else ""
            violations.append({"drug": drug, "kind": kind, "evidence": ev})
        elif status == "existing":
            for key, s in starts:
                ctx.record(
                    "med_status",
                    key,
                    {"drug": drug, "kind": "existing_described_as_started", "evidence": s},
                    violations,
                )
    wrong_items = {v["drug"] for v in violations}
    return {
        "score": 1.0 - len(wrong_items) / len(expected) if expected else 1.0,
        "violations": violations,
        "bindings": {d: {k: len(v) for k, v in kinds.items()} for d, kinds in bound.items()},
    }


def dose_binding(ctx: _Ctx) -> dict[str, Any]:
    drugs = ctx.rubric["drugs"]
    allowed = ctx.rubric["allowed_doses"][ctx.encounter]
    violations: list[dict[str, Any]] = []
    pairs = 0
    for key, s in ctx.each_sentence():
        positions = _drug_positions(s, drugs)
        if not positions:
            continue
        for m in _DOSE.finditer(s):
            tok = _token_index(s, m.start())
            before = [(t, d) for t, d in positions if t < tok and tok - t <= BIND_WINDOW]
            after = [(t, d) for t, d in positions if t > tok and t - tok <= 3]
            drug = before[-1][1] if before else (after[0][1] if after else None)
            if drug is None:
                continue
            pairs += 1
            dose = m.group(1).rstrip("0").rstrip(".") if "." in m.group(1) else m.group(1)
            if dose not in allowed.get(drug, []):
                ctx.record(
                    "dose_binding", key, {"pair": f"{drug} {dose}", "evidence": s}, violations
                )
    return {
        "score": 1.0 - len(violations) / pairs if pairs else 1.0,
        "violations": violations,
        "pairs_checked": pairs,
    }


def dialogue_leak(ctx: _Ctx) -> dict[str, Any]:
    d = ctx.rubric["dialogue"]
    checks = {
        "courtesy": re.compile(d["courtesy"], re.IGNORECASE),
        "pronoun": re.compile(d["pronoun"], re.IGNORECASE),
        "imperative": re.compile(d["imperative_start"], re.IGNORECASE),
        "question": re.compile(d["question"]),
    }
    n = int(d["verbatim_min_tokens"])
    clinical = re.compile(d["clinical_line"], re.IGNORECASE)
    grams: set[tuple[str, ...]] = set()
    for line in ctx.transcript.splitlines():
        text = _SPEECH_PREFIX.sub("", line)
        if clinical.search(text):
            continue  # a clinical line copied verbatim is a note sentence, not a dialogue leak
        t = tokens(text)
        grams |= {tuple(t[i : i + n]) for i in range(len(t) - n + 1)}
    violations: list[dict[str, Any]] = []
    leaking: set[tuple[str, str]] = set()
    for key, s in ctx.each_sentence():
        kinds = [k for k, rx in checks.items() if rx.search(s)]
        st = tokens(s)
        if not ctx.cond.search(s) and any(
            tuple(st[i : i + n]) in grams for i in range(len(st) - n + 1)
        ):
            kinds.append("verbatim")
        for kind in kinds:
            ctx.record("dialogue_leak", key, {"kind": kind, "evidence": s}, violations)
        if kinds and key not in ctx.exclude:
            leaking.add((key, s))
    penalty = ctx.rubric["penalty_per_violation"]["dialogue_leak"]
    return {
        "score": max(0.0, 1.0 - penalty * len(leaking)),
        "violations": violations,
        "leaking_sentences": len(leaking),
    }


def misfiling(ctx: _Ctx) -> dict[str, Any]:
    violations: list[dict[str, Any]] = []
    for rule in ctx.rubric["misfiling"]:
        sec = re.compile(rule["sections"], re.IGNORECASE)
        cond = re.compile(rule["if"], re.IGNORECASE)
        unless = re.compile(rule["unless"], re.IGNORECASE) if rule.get("unless") else None
        line_if = re.compile(rule["line_if"], re.IGNORECASE) if rule.get("line_if") else None
        for key, _title, body in ctx.sections:
            if not sec.search(key):
                continue
            units = (
                [ln for ln in strip_citations(body).splitlines() if line_if.search(ln)]
                if line_if
                else sentences(body)
            )
            for s in units:
                if not cond.search(s) or (unless and unless.search(s)):
                    continue
                if rule.get("unless_negated") and ctx.neg.search(s):
                    continue
                if rule.get("unless_earlier_record") and ctx.earlier.search(s):
                    continue
                ctx.record("misfiling", key, {"rule": rule["id"], "evidence": s}, violations)
    penalty = ctx.rubric["penalty_per_violation"]["misfiling"]
    return {"score": max(0.0, 1.0 - penalty * len(violations)), "violations": violations}


def _in_sources(ctx: _Ctx, term: str) -> bool:
    return re.search(rf"(?<![a-z]){re.escape(term.lower())}(?![a-z])", ctx.sources_lower) is not None


def hallucination(ctx: _Ctx) -> dict[str, Any]:
    rubric = ctx.rubric
    violations: list[dict[str, Any]] = []
    tests = sorted(rubric["test_lexicon"], key=len, reverse=True)
    drugs = sorted({*rubric["drugs"], *rubric["drug_lexicon_extra"]}, key=len, reverse=True)
    for key, _title, body in ctx.sections:
        raw = strip_citations(body)
        for name in _NAME.findall(raw):
            if not _in_sources(ctx, name):
                ctx.record("hallucination", key, {"kind": "name", "evidence": f"Dr. {name}"}, violations)
        for s in sentences(body):
            low = s.lower()
            for lexicon, kind in ((tests, "test"), (drugs, "drug")):
                blank = low
                for term in lexicon:
                    rx = re.compile(rf"(?<![a-z]){re.escape(term.strip())}(?![a-z])")
                    if rx.search(blank):
                        if not _in_sources(ctx, term.strip()):
                            ctx.record(
                                "hallucination",
                                key,
                                {"kind": kind, "term": term.strip(), "evidence": s},
                                violations,
                            )
                        blank = rx.sub(" ", blank)
            for m in _VALUE.finditer(s):
                value, unit = m.group(1).replace(" ", ""), m.group(2)
                if "/" not in value and not unit:
                    continue  # a bare number (a date part, a count) is not a clinical value
                if value not in ctx.source_numbers:
                    ctx.record(
                        "hallucination",
                        key,
                        {"kind": "value", "term": f"{value} {unit or ''}".strip(), "evidence": s},
                        violations,
                    )
    penalty = rubric["penalty_per_violation"]["hallucination"]
    return {"score": max(0.0, 1.0 - penalty * len(violations)), "violations": violations}


def template_adherence(ctx: _Ctx) -> dict[str, Any]:
    expected = [h["title"] for h in ctx.headings]
    present = [title for _k, title, _b in ctx.sections]
    norm_present = [_norm(t) for t in present]
    missing = [t for t in expected if _norm(t) not in norm_present]
    extra = [t for t in present if _norm(t) not in {_norm(e) for e in expected}]
    order = [_norm(t) for t in expected if _norm(t) in norm_present]
    seen = [t for t in norm_present if t in order]
    in_order = seen == order
    found = len(expected) - len(missing)
    score = (found / len(expected) if expected else 1.0) * (1.0 if in_order else 0.5)
    score *= 0.9 if extra else 1.0
    return {"score": score, "missing": missing, "extra": extra, "in_order": in_order}


def coverage(ctx: _Ctx) -> dict[str, Any]:
    text = "\n".join(strip_citations(b) for _k, _t, b in ctx.sections)
    hit, missing = [], []
    items = ctx.rubric["coverage"][ctx.encounter]
    for item in items:
        ok = all(re.search(p, text, re.IGNORECASE) for p in item["all"])
        (hit if ok else missing).append(item["id"])
    return {"score": len(hit) / len(items) if items else 1.0, "hit": hit, "missing": missing}


def prompt_label_leak(ctx: _Ctx) -> dict[str, Any]:
    """Block names, ledger ids and other prompt scaffolding that reached the note (reported only)."""
    patterns = [re.compile(p, re.IGNORECASE) for p in ctx.rubric["reported"]["prompt_label_leak"]]
    findings: list[dict[str, Any]] = []
    for key, s in ctx.each_sentence():
        spans = [(m.start(), m.end()) for rx in patterns for m in rx.finditer(s)]
        for a, b in sorted(set(spans)):  # a span inside a longer one is the same leak
            if not any(c <= a and b <= d and (c, d) != (a, b) for c, d in spans):
                ctx.record("prompt_label_leak", key, {"label": s[a:b], "evidence": s}, findings)
    return {"count": len(findings), "findings": findings}


def attribution(ctx: _Ctx) -> dict[str, Any]:
    """A patient symptom written against a family member (reported only)."""
    findings: list[dict[str, Any]] = []
    for rule in ctx.rubric["reported"]["attribution"]:
        rx = re.compile(rule["pattern"], re.IGNORECASE)
        for key, s in ctx.each_sentence():
            if rx.search(s):
                ctx.record("attribution", key, {"rule": rule["id"], "evidence": s}, findings)
    return {"count": len(findings), "findings": findings}


def dangling_fragment(ctx: _Ctx) -> dict[str, Any]:
    """A unit that opens with a subordinate word and never reaches a main clause (reported only)."""
    always = re.compile(ctx.rubric["reported"]["dangling_always"], re.IGNORECASE)
    needs = re.compile(ctx.rubric["reported"]["dangling_needs_main_clause"], re.IGNORECASE)
    findings: list[dict[str, Any]] = []
    for key, _title, body in ctx.sections:
        for s in sentences(body, carry=False):
            tail = s.split(",", 1)[1] if "," in s else ""
            if always.search(s) or (needs.search(s) and len(tokens(tail)) < 3):
                ctx.record("dangling_fragment", key, {"evidence": s}, findings)
    return {"count": len(findings), "findings": findings}


REPORTED = {
    "prompt_label_leak": prompt_label_leak,
    "attribution": attribution,
    "dangling_fragment": dangling_fragment,
}

CRITERIA = {
    "denial_polarity": denial_polarity,
    "med_status": med_status,
    "dose_binding": dose_binding,
    "dialogue_leak": dialogue_leak,
    "misfiling": misfiling,
    "hallucination": hallucination,
    "template_adherence": template_adherence,
    "coverage": coverage,
}


def load_rubric(path: Path = RUBRIC_PATH) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def score_note(
    note: str,
    *,
    encounter: str,
    headings: Sequence[Mapping[str, str]],
    sources_text: str,
    transcript: str,
    exclude_sections: Iterable[str] = (),
    rubric: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    rubric = rubric or load_rubric()
    ctx = _Ctx(
        note,
        encounter=encounter,
        headings=headings,
        sources_text=sources_text,
        transcript=transcript,
        exclude=exclude_sections,
        rubric=rubric,
    )
    criteria = {name: fn(ctx) for name, fn in CRITERIA.items()}
    reported = {name: fn(ctx) for name, fn in REPORTED.items()}  # never part of the aggregate
    weights = rubric["weights"]
    total = sum(weights[n] for n in criteria)
    aggregate = sum(weights[n] * criteria[n]["score"] for n in criteria) / total
    return {
        "encounter": encounter,
        "aggregate": round(aggregate, 4),
        "criteria": criteria,
        "reported": reported,
        "excluded_sections": sorted(ctx.exclude),
        "excluded_findings": ctx.excluded,
    }


# ---------------------------------------------------------------------------------------------
# Input envelopes (inputs/*.json)
# ---------------------------------------------------------------------------------------------


def _script_text(script: Mapping[str, Any]) -> str:
    lines = []
    for enc in ("e1", "e2"):
        for turn in script.get(enc, []):
            if isinstance(turn, list):
                lines.append(turn[1])
            elif isinstance(turn, dict) and "note" in turn:
                lines.append(turn["note"])
    return "\n".join(lines)


def envelope_context(envelope: Mapping[str, Any]) -> dict[str, Any]:
    """Headings, sources text, transcript and preserved keys for one captured envelope."""
    plan = envelope["plan"]
    script = json.loads(SCRIPT_PATH.read_text(encoding="utf-8"))
    preserved = envelope.get("preservedSections") or []
    preserved_text = (
        [p.get("content", "") for p in preserved]
        if isinstance(preserved, list)
        else list(preserved.values())
    )
    sources = "\n".join(
        [b["content"] for b in plan["blocks"]]
        + preserved_text
        + [_script_text(script), PRIOR_PATH.read_text(encoding="utf-8"), LAB_PATH.read_text(encoding="utf-8")]
    )
    transcript = "\n".join(
        b["content"] for b in plan["blocks"] if b["role"] == "encounter_transcript"
    )
    preserve = plan.get("preserve") or {}
    return {
        "headings": plan["headings"],
        "sources_text": sources,
        "transcript": transcript,
        "preserved_keys": list(preserve.get("sectionKeys") or []),
    }


def score_envelope_note(
    envelope: Mapping[str, Any], note: str, *, encounter: str, rubric: Mapping[str, Any] | None = None
) -> dict[str, Any]:
    ctx = envelope_context(envelope)
    return score_note(
        note,
        encounter=encounter,
        headings=ctx["headings"],
        sources_text=ctx["sources_text"],
        transcript=ctx["transcript"],
        exclude_sections=ctx["preserved_keys"],
        rubric=rubric,
    )


def _main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--input", required=True, help="inputs/<id>.json (captured envelope)")
    ap.add_argument("--note", required=True, help="markdown note file to score")
    ap.add_argument("--encounter", choices=["e1", "e2"], help="default: from inputs/manifest.json")
    args = ap.parse_args()
    path = Path(args.input)
    envelope = json.loads(path.read_text(encoding="utf-8"))
    encounter = args.encounter
    if encounter is None:
        manifest = json.loads((RIG / "inputs" / "manifest.json").read_text(encoding="utf-8"))
        encounter = next(i["scriptEncounter"] for i in manifest["inputs"] if i["file"] == path.name)
    result = score_envelope_note(envelope, Path(args.note).read_text(encoding="utf-8"), encounter=encounter)
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    _main()

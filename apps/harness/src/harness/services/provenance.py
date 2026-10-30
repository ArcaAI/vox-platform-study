"""Deterministic Phase-1 provenance (citationsMap) builder.

Phase-1 has no LLM claim-extractor, so the loop derives a deterministic
``citationsMap`` from the note entities: each distinct note entity becomes a
claim, attributed to the SOAP section that contains it. A note entity grounded
in the transcript (a same-text transcript NER span, or a verbatim transcript
mention) carries that transcript evidence span and is ``verified``; an
ungrounded one is ``unverified`` with no evidence — never silently asserted, so
citation-presence / entity-faithfulness can act on it (per the degradation
policy).

Shape matches the ``SummaryMeta.citationsMap`` contract:
``{"claims": [{id, text, section(S|O|A|P), confidence, status, evidence:[...],
entityRefs:[], knowledgeChunkIds:[]}]}``.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator, Sequence
from typing import Any

from harness.guides.retrieval.prompt import extract_cited_ids
from harness.sensors.base import SUBWORD_MARKER, NEREntity, normalize_text
from harness.services.note_plan.executor import SECTION_NOT_GENERATED_MARKER

# SOAP property name -> single-letter section code (matches the sensors).
_SECTION_CODES = (
    ("subjective", "S"),
    ("objective", "O"),
    ("assessment", "A"),
    ("plan", "P"),
)
_DEFAULT_SECTION = "A"

# SentencePiece "▁" (U+2581) word-boundary marker. NER spans tokenized by a
# SentencePiece model can carry it (e.g. "▁October"); it must never leak into the
# human-readable citation claim text / evidence quote, nor into the keys used to
# match an entity against the (plain) SOAP section text / transcript. Single
# source: the same constant the base ``normalize_text`` strips.
_SUBWORD_MARKER = SUBWORD_MARKER

# Max character gap between one NER span's end and the next span's start for them to
# count as contiguous. Live NLP token spans touch at 0; an occasional boundary char
# (a slash/comma the tokenizer kept separate) yields 1.
_CONTIGUOUS_GAP = 1


def _clean_claim_text(text: str) -> str:
    """Strip SentencePiece ``▁`` markers and collapse to clean human-readable text.

    Replaces every ``▁`` (U+2581) with a regular space and collapses runs of
    whitespace (so ``"▁October ▁2025"`` -> ``"October 2025"``). Legitimate content
    (letters, digits, punctuation) is untouched, so ``"120/80 mmHg"`` is preserved.
    """
    if not text:
        return text
    return " ".join(text.replace(_SUBWORD_MARKER, " ").split())


def _match_norm(text: str) -> str:
    """Matching key with ``▁`` stripped, then normalized (case-fold + ws-collapse).

    The live NER returns ``▁``-bearing subword surfaces ("▁amlodipine") while the
    SOAP section text and transcript are plain. Section derivation and transcript
    grounding must compare like with like, so every match goes through this
    ▁-insensitive key — without it a marker-bearing entity never matches its
    section and silently collapses to the default ("A").
    """
    return normalize_text(_clean_claim_text(text))


def _is_inside_tag(entity_type: str) -> bool:
    """True for a BIO ``I-*`` continuation tag (the token extends the prior entity)."""
    return entity_type.upper().startswith("I-")


def _aggregate_subword_entities(entities: Sequence[NEREntity]) -> list[NEREntity]:
    """Merge BIO subword tokens into coherent phrase-entities.

    The live NER (``/classify/tokens``) emits one entity per SentencePiece token
    with BIO tags (``B-MEDICATION``, ``I-DOSAGE``, ...). A ``B-``/bare/``O`` token
    starts a new entity; each trailing ``I-*`` token that is offset-contiguous with
    the running span extends it. Tokens are detokenized by concatenating their raw
    surfaces and converting ``▁`` -> space, so ``["▁5","▁mg","▁once","▁daily"]`` ->
    ``"5 mg once daily"`` and ``["▁130","/","80","▁mmHg"]`` -> ``"130/80 mmHg"``.

    Without this, one claim per subword fragments dosages / lab values into bare
    unit tokens and floods citation-verify. Entities lacking usable offsets (the
    deterministic Phase-1 fixtures, which already supply whole-entity spans) never
    satisfy contiguity, so each stays its own claim.
    """
    groups: list[list[NEREntity]] = []
    for entity in entities:
        prev = groups[-1][-1] if groups else None
        contiguous = (
            prev is not None
            and entity.start >= 0
            and prev.end >= 0
            and 0 <= entity.start - prev.end <= _CONTIGUOUS_GAP
        )
        if prev is not None and _is_inside_tag(entity.type) and contiguous:
            groups[-1].append(entity)
        else:
            groups.append([entity])

    merged: list[NEREntity] = []
    for group in groups:
        raw = "".join(part.text for part in group)
        merged.append(
            NEREntity(
                text=_clean_claim_text(raw),
                type=group[0].type,
                start=group[0].start,
                end=group[-1].end,
            )
        )
    return merged


# Non-clinical NER noise the entity-level sensors must ignore: spoken-number
# "mic check" counting words ("one, two, three") and bare function words the
# tokenizer occasionally surfaces as standalone entities. Conservative — a span
# is dropped only when EVERY one of its tokens is noise, so a real phrase that
# merely contains such a word ("two week history", "day three of symptoms")
# survives.
_COUNTING_WORDS = frozenset(
    {
        "zero",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "eleven",
        "twelve",
    }
)
_STOPWORDS = frozenset(
    {
        "the",
        "a",
        "an",
        "and",
        "or",
        "of",
        "to",
        "in",
        "on",
        "at",
        "is",
        "are",
        "was",
        "were",
        "be",
        "with",
        "for",
        "this",
        "that",
    }
)
_NOISE_TOKENS = _COUNTING_WORDS | _STOPWORDS


def _is_noise_entity(text: str) -> bool:
    """True when every token of ``text`` is non-clinical noise (or it is empty)."""
    norm = normalize_text(text)
    if not norm:
        return True
    return all(token in _NOISE_TOKENS for token in norm.split())


def clean_entities_for_sensors(entities: Sequence[NEREntity]) -> list[NEREntity]:
    """Clean NER entities for the entity-level sensors — one shared cleanup.

    Reuses the claims-path subword aggregation (``_aggregate_subword_entities``,
    which merges ``B-``/``I-`` BIO subword tokens into phrase-entities and strips
    the ``▁`` marker via ``_clean_claim_text``) so ``entity_faithfulness`` /
    ``coverage_omission`` see exactly the same merged, marker-free surfaces the
    ``citationsMap`` does — no divergent second implementation. Then drops spans
    that are pure non-clinical noise (mic-check counting words / bare stopwords /
    empty tokens) so a "one, two, three" mic check or a stray ``▁One`` fragment
    never counts as a clinical entity.
    """
    merged = _aggregate_subword_entities(entities)
    return [entity for entity in merged if not _is_noise_entity(entity.text)]


def _derive_section(entity_norm: str, soap_sections: dict[str, Any]) -> str:
    """Return the S/O/A/P code of the first section whose text contains the entity."""
    for key, code in _SECTION_CODES:
        value = soap_sections.get(key)
        if value is None:
            continue
        if entity_norm and entity_norm in normalize_text(str(value)):
            return code
    return _DEFAULT_SECTION


def _evidence_for(
    entity: NEREntity,
    *,
    transcript_by_norm: dict[str, NEREntity],
    transcript_norm: str,
    transcript_text: str,
    transcript_context_item_id: str | None,
) -> dict[str, Any] | None:
    """Build a transcript evidence span for a grounded entity, else ``None``."""
    norm = _match_norm(entity.text)
    if not norm:
        return None

    match = transcript_by_norm.get(norm)
    if match is not None:
        return {
            "transcriptContextItemId": transcript_context_item_id,
            "startOffset": match.start,
            "endOffset": match.end,
            "quote": _clean_claim_text(match.text),
        }

    if norm in transcript_norm:
        idx = transcript_text.lower().find(entity.text.lower())
        return {
            "transcriptContextItemId": transcript_context_item_id,
            "startOffset": idx,
            "endOffset": idx + len(entity.text) if idx >= 0 else -1,
            "quote": _clean_claim_text(entity.text),
        }
    return None


def _section_cited_ids(
    soap_sections: dict[str, Any], retrieved_chunk_ids: Sequence[str]
) -> dict[str, list[str]]:
    """Map each S/O/A/P code to the retrieved chunk ids the model cited in it.

    StrictCitations: the model cites supporting chunks inline with ``[[kb:<id>]]``.
    Parsing is **strict** — only ids that were actually retrieved survive — so a
    hallucinated citation never reaches ``knowledgeChunkIds``. Empty universe ->
    every section maps to ``[]`` (markers ignored).
    """
    allowed = {cid for cid in retrieved_chunk_ids if cid}
    if not allowed:
        return {}
    cited: dict[str, list[str]] = {}
    for key, code in _SECTION_CODES:
        value = soap_sections.get(key)
        if value is None:
            continue
        ids = extract_cited_ids(str(value), allowed)
        if ids:
            cited[code] = ids
    return cited


def build_citations_map(
    *,
    soap_sections: dict[str, Any],
    note_entities: Sequence[NEREntity],
    transcript_entities: Sequence[NEREntity],
    transcript_text: str = "",
    transcript_context_item_id: str | None = None,
    retrieved_chunk_ids: Sequence[str] = (),
) -> dict[str, Any]:
    """Derive a deterministic ``{"claims": [...]}`` provenance map.

    ``retrieved_chunk_ids`` (Phase 3) is the set of chunk ids the JIT retriever
    surfaced for this generation; when present, each claim's ``knowledgeChunkIds``
    is filled from the StrictCitations ``[[kb:<id>]]`` markers the model wrote in
    that claim's SOAP section (section-level attribution). Absent retrieval (the
    flag-off Phase-1/2 path) the field stays ``[]``.
    """
    section_cited = _section_cited_ids(soap_sections, retrieved_chunk_ids)

    # Collapse live BIO subword tokens into coherent phrase-entities before deriving
    # claims (no-op for the whole-entity Phase-1 fixtures).
    note_entities = _aggregate_subword_entities(note_entities)
    transcript_entities = _aggregate_subword_entities(transcript_entities)

    transcript_by_norm: dict[str, NEREntity] = {}
    for entity in transcript_entities:
        key = _match_norm(entity.text)
        if key and key not in transcript_by_norm:
            transcript_by_norm[key] = entity
    transcript_norm = _match_norm(transcript_text)

    claims: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entity in note_entities:
        norm = _match_norm(entity.text)
        if not norm or norm in seen:
            continue
        seen.add(norm)

        evidence = _evidence_for(
            entity,
            transcript_by_norm=transcript_by_norm,
            transcript_norm=transcript_norm,
            transcript_text=transcript_text,
            transcript_context_item_id=transcript_context_item_id,
        )
        section = _derive_section(norm, soap_sections)
        claims.append(
            {
                "id": f"claim-{len(claims) + 1}",
                "text": _clean_claim_text(entity.text),
                "section": section,
                "confidence": 1.0 if evidence else 0.0,
                "status": "verified" if evidence else "unverified",
                "evidence": [evidence] if evidence else [],
                "entityRefs": [],
                "knowledgeChunkIds": list(section_cited.get(section, [])),
            }
        )

    return {"claims": claims}


# ---------------------------------------------------------------------------
# TASK-1107 OD-4 — STATEMENT claims for the groundedness sensor.
#
# `build_citations_map` above stays the NER-span claim set its other consumers read
# (citation_presence, citation_verify, the persisted citationsMap). Groundedness judges the
# note's own sentences instead: an entity span ("ago", "500 mg") is not a statement a judge can
# entail, so 61 of them bought one verdict each about nothing.
# ---------------------------------------------------------------------------

# The marker the note writes for a section the consultation did not cover (OD-1): not a claim.
NOT_DISCUSSED_MARKER = "not discussed"
# A sentence shorter than this many words is restated under its section heading before it is
# judged ("Aspirin" under Medications → "Medications: Aspirin").
_CONTEXTUALIZE_BELOW_WORDS = 3
# The smallest statement that is judged at all (after restating): fewer words or characters is a
# fragment that asserts nothing checkable.
_MIN_STATEMENT_WORDS = 2
_MIN_STATEMENT_CHARS = 8

# `[S7 E1]`, `[A1]`, `[R2 …]` source labels — the `@arcaai/types` CITATION_LABEL_PATTERN.
_CITATION_LABEL_RE = re.compile(r"[ \t]*\[[SAR]\d+(?:[ \t][^\]\n]*)?\]")
# `[[seg:<id>]]` / `[[kb:<id>]]` StrictCitations markers.
_CITATION_MARKER_RE = re.compile(r"[ \t]*\[\[[a-z]+:[^\]]*\]\]")
_MD_HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+(?P<heading>.+?)\s*#*\s*$")
# `**Label:** rest` / `**Label**: rest` / `**Label**` at the start of a line.
_BOLD_LABEL_RE = re.compile(r"^\s*\*\*(?P<label>[^*\n]{1,80}?)\s*:?\s*\*\*\s*:?\s*(?P<rest>.*)$")
# A short `Heading:` line with nothing after the colon.
_COLON_HEADING_RE = re.compile(r"^\s*(?P<heading>[A-Za-z][A-Za-z0-9 /&(),'-]{0,60}):\s*$")
_BULLET_RE = re.compile(r"^\s*(?:[-*•+]|\d{1,3}[.)])\s+")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])")
_WORD_RE = re.compile(r"[A-Za-z0-9]+")
# A full stop after one of these never ends a sentence ("Dr. Menon", "e.g. Paracetamol").
_ABBREVIATIONS = frozenset(
    {
        "dr",
        "drs",
        "mr",
        "mrs",
        "ms",
        "prof",
        "sr",
        "jr",
        "vs",
        "approx",
        "eg",
        "ie",
        "cf",
        "e.g",
        "i.e",
    }
)
# Dosing / route abbreviations ("b.d.", "t.d.s.", "p.r.n."): they often END a sentence, so they
# only hold the sentence open when what follows continues it (a number or a bracket).
_DOSING_ABBREVIATIONS = frozenset(
    {"od", "bd", "tds", "qds", "bid", "tid", "qid", "prn", "po", "iv", "im", "sc", "sl", "stat"}
)
_DOTTED_ABBREVIATION_RE = re.compile(r"(?:[a-z]\.)+[a-z]")
_NORMALIZED_NOT_GENERATED = normalize_text(SECTION_NOT_GENERATED_MARKER).rstrip(".")


def _clean_statement(text: str) -> str:
    text = _CITATION_MARKER_RE.sub("", _CITATION_LABEL_RE.sub("", text))
    text = text.replace("**", "").replace("__", "").replace("`", "")
    return " ".join(text.split())


def _is_marker(text: str) -> bool:
    """A section marker the note writes in place of content: never a statement to judge."""
    normalized = normalize_text(text).rstrip(".")
    return normalized in (NOT_DISCUSSED_MARKER, _NORMALIZED_NOT_GENERATED)


def _holds_sentence_open(before: str, after: str) -> bool:
    """Whether the full stop ending ``before`` is an abbreviation that ``after`` continues."""
    token = before.rsplit(" ", 1)[-1].lstrip("([").lower()
    if not token.endswith("."):
        return False
    stem = token[:-1]
    if stem in _ABBREVIATIONS:
        return True
    if stem.replace(".", "") in _DOSING_ABBREVIATIONS or _DOTTED_ABBREVIATION_RE.fullmatch(stem):
        return bool(after) and (after[0].isdigit() or after[0] in "([")
    return False


def _split_sentences(text: str) -> list[str]:
    """``text`` split into sentences, keeping abbreviations inside the sentence they belong to."""
    sentences: list[str] = []
    for part in _SENTENCE_SPLIT_RE.split(text):
        if sentences and _holds_sentence_open(sentences[-1], part):
            sentences[-1] = f"{sentences[-1]} {part}"
        else:
            sentences.append(part)
    return sentences


def _heading_index(headings: Sequence[tuple[str, str]] | None) -> dict[str, str]:
    """``{normalized title or key: section key}`` for the template's ``(key, title)`` headings."""
    index: dict[str, str] = {}
    for key, title in headings or ():
        for name in (title, key.replace("_", " ")):
            index.setdefault(normalize_text(name).strip(":"), key)
    return index


def _json_sections(note_text: str) -> list[tuple[str, str]] | None:
    """`(section, text)` pairs of a JSON note, or ``None`` when it is not a JSON object."""
    try:
        parsed = json.loads(note_text)
    except (json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(parsed, dict):
        return None

    def _walk(section: str, value: Any) -> Iterator[tuple[str, str]]:
        if isinstance(value, str):
            yield section, value
        elif isinstance(value, list):
            for entry in value:
                yield from _walk(section, entry)
        elif isinstance(value, dict):
            for nested in value.values():
                yield from _walk(section, nested)

    return [pair for key, value in parsed.items() for pair in _walk(str(key), value)]


def _markdown_sections(note_text: str, section: str = "") -> list[tuple[str, str]]:
    """`(section, line)` pairs of a markdown / prose note; a bullet is its own line."""
    pairs: list[tuple[str, str]] = []
    for raw in note_text.splitlines():
        if not raw.strip():
            continue
        heading = _MD_HEADING_RE.match(raw) or _COLON_HEADING_RE.match(raw)
        if heading:
            section = _clean_statement(heading.group("heading")).rstrip(":")
            continue
        is_bullet = bool(_BULLET_RE.match(raw))
        line = _BULLET_RE.sub("", raw, count=1)
        bold = _BOLD_LABEL_RE.match(line)
        if bold and not is_bullet:
            # `**Plan:** …` at a line start opens a section; inside a bullet it is a field label.
            section = _clean_statement(bold.group("label"))
            line = bold.group("rest")
        elif bold:
            line = f"{bold.group('label')}: {bold.group('rest')}".rstrip(": ")
        if line.strip():
            pairs.append((section, line))
    return pairs


def build_statement_claims(
    note_text: str, *, headings: Sequence[tuple[str, str]] | None = None
) -> list[dict[str, Any]]:
    """The note's statements as groundedness claims: ``[{id, text, section, evidence: []}]``.

    Each section of the note (JSON object values, or markdown sections under ``#`` /
    ``**Label:**`` / ``Label:`` headings) is split into bullets and sentences (an abbreviation
    such as ``Dr.`` or ``e.g.`` does not end one); citation labels and markers are stripped, the
    ``Not discussed`` and section-not-generated markers are skipped, a statement under three
    words is restated under its heading, and what is still under the minimum is dropped.
    Duplicates (same normalized text) are judged once. A statement's premise is the whole
    source set, so it carries no evidence span of its own. Ids are ``stmt-<n>`` in note order.

    ``headings`` — the template's ``(key, title)`` pairs, when known (a NotePlan run): a statement
    under a heading that names one of them also carries that ``sectionKey``, which is what a regen
    targets. ``section`` stays the heading as written.
    """
    heading_index = _heading_index(headings)
    if not note_text or not note_text.strip():
        return []
    json_sections = _json_sections(note_text)
    sections = (
        _markdown_sections(note_text)
        if json_sections is None
        # A JSON section's value may itself be lines / bullets.
        else [pair for key, value in json_sections for pair in _markdown_sections(value, key)]
    )

    claims: list[dict[str, Any]] = []
    seen: set[str] = set()
    for section, block in sections:
        cleaned_block = _clean_statement(block)
        if not cleaned_block or _is_marker(cleaned_block):
            continue
        for sentence in _split_sentences(cleaned_block):
            sentence = sentence.strip()
            if not sentence or _is_marker(sentence):
                continue
            words = _WORD_RE.findall(sentence)
            if len(words) < _CONTEXTUALIZE_BELOW_WORDS and section:
                sentence = f"{section}: {sentence}"
                words = _WORD_RE.findall(sentence)
            if len(words) < _MIN_STATEMENT_WORDS or len(sentence) < _MIN_STATEMENT_CHARS:
                continue
            key = normalize_text(sentence)
            if key in seen:
                continue
            seen.add(key)
            claim: dict[str, Any] = {
                "id": f"stmt-{len(claims) + 1}",
                "text": sentence,
                "section": section,
                "evidence": [],
            }
            section_key = heading_index.get(normalize_text(section).strip(":"))
            if section_key:
                claim["sectionKey"] = section_key
            claims.append(claim)
    return claims


# The SOAP sections a JSON / SOAP-headed note names, as the feed shows them.
_SOAP_TITLES = {
    "s": "Subjective",
    "subjective": "Subjective",
    "o": "Objective",
    "objective": "Objective",
    "a": "Assessment",
    "assessment": "Assessment",
    "p": "Plan",
    "plan": "Plan",
}
# The assurance-event `label` is at most 256 characters (apps/api DTO); a heading is far shorter.
_MAX_LABEL_TITLE_CHARS = 200


def statement_feed_labels(
    claims: Sequence[dict[str, Any]], *, headings: Sequence[tuple[str, str]] | None = None
) -> dict[str, str]:
    """``{claim id: label}`` for the live assurance feed — "Plan · statement 2".

    TASK-1107 lane E2. The feed's contract is NO PHI (claim ids, sensor keys, verdicts), so a
    label is built only from CONFIGURATION: the template heading the statement's ``sectionKey``
    names, else a SOAP section name, plus the statement's ordinal within that section. A
    statement under any other heading (written by the model, so possibly PHI) is "Statement n".
    """
    titles = dict(headings or ())
    per_title: dict[str, int] = {}
    labels: dict[str, str] = {}
    for n, claim in enumerate(claims, start=1):
        ref = str(claim.get("id") or "")
        if not ref:
            continue
        title = titles.get(str(claim.get("sectionKey") or "")) or _SOAP_TITLES.get(
            str(claim.get("section") or "").strip().lower()
        )
        if title:
            title = title[:_MAX_LABEL_TITLE_CHARS]
            per_title[title] = per_title.get(title, 0) + 1
            labels[ref] = f"{title} · statement {per_title[title]}"
        else:
            labels[ref] = f"Statement {n}"
    return labels

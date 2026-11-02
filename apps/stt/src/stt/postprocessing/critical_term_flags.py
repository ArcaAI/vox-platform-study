"""Critical-term flags: mark a suspect number, dose or script run; never change the text.

An ASR error in a number, a dose or a drug name reads like any other sentence, and the
standing directive is that no decoded word is filtered or replaced. So this stage only
describes the text it is given: each flag names a span and why it looks wrong, and a human
decides. Nothing here returns text, and the caller publishes what it already had.

Every rule comes from the ASR model row (``AiModel._metadata.asr.criticalTermFlags``, carried
on the resolved spec). A section that is absent switches its rule off, so a row with no
opinion raises no flags at all and there is no band or term list in this file.

Flags over-mark by design and do not prove an error: a correct but unusual value can be
flagged, and an error with no wrong number, dose or script in it cannot be.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

#: One flag on the wire. ``start``/``end`` are code-point offsets into the published text;
#: ``text`` repeats the span so a UTF-16 consumer need not convert them.
CriticalTermFlag = dict[str, Any]

_NUMBER = r"\d+(?:,\d{3})*(?:\.\d+)?"
#: Stop a number match from backing off to a prefix of a longer number.
_NUMBER_END = r"(?!\d)(?![.,]\d)"
_NOT_INSIDE_NUMBER = r"(?<![\d.,])"
_NOT_A_LONGER_WORD = r"(?![^\W\d_])"
#: A number with whatever unit is glued to it, for comparing repeats.
_NUMBER_TOKEN = re.compile(rf"{_NOT_INSIDE_NUMBER}{_NUMBER}{_NUMBER_END}[^\W\d_%]*%?")
_REPEAT_GAP = re.compile(r"[\s,.;:]+")


def _alternation(terms: Iterable[str]) -> str:
    """Longest first, so ``mg/dl`` wins over ``mg``."""
    unique = {term.strip() for term in terms if term.strip()}
    if not unique:
        raise ValueError("a critical-term list is empty")
    return "|".join(re.escape(term) for term in sorted(unique, key=len, reverse=True))


@dataclass(frozen=True)
class _QuantityBand:
    id: str
    pattern: re.Pattern[str]
    min: float
    max: float


@dataclass(frozen=True)
class CompiledCriticalTermFlags:
    bands: tuple[_QuantityBand, ...] = ()
    split_group: re.Pattern[str] | None = None
    adjacent_after_term: re.Pattern[str] | None = None
    min_repeat_run: int | None = None
    dose_missing_unit: re.Pattern[str] | None = None
    script_min_run_letters: int | None = None


def _compile_bands(raw: object) -> tuple[_QuantityBand, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list):
        raise ValueError("quantityBands must be a list")
    bands = []
    for band in raw:
        units = _alternation(band["units"])
        pattern = re.compile(
            rf"{_NOT_INSIDE_NUMBER}(?P<value>{_NUMBER}){_NUMBER_END}\s*(?:{units}){_NOT_A_LONGER_WORD}",
            re.IGNORECASE,
        )
        bands.append(
            _QuantityBand(str(band["id"]), pattern, float(band["min"]), float(band["max"]))
        )
    return tuple(bands)


def compile_critical_term_flags(
    config: Mapping[str, Any] | None,
) -> CompiledCriticalTermFlags | None:
    """Compile a row's rules, or ``None`` when it has none. Raises ``ValueError`` when malformed."""
    if not config:
        return None
    try:
        shape = config.get("numberShape") or {}
        dose = config.get("doseTerms")
        script = config.get("script")
        split = shape.get("splitGroups")
        adjacent = shape.get("adjacentAfterTerms")
        dose_pattern = None
        if dose is not None:
            dose_pattern = re.compile(
                rf"\b(?:{_alternation(dose['terms'])})\s+{_NUMBER}{_NUMBER_END}"
                rf"(?!\s*(?:{_alternation(dose['units'])}){_NOT_A_LONGER_WORD})",
                re.IGNORECASE,
            )
        return CompiledCriticalTermFlags(
            bands=_compile_bands(config.get("quantityBands")),
            split_group=(
                re.compile(rf"{_NOT_INSIDE_NUMBER}\d{{1,3}}\s+(?:{_alternation(split)})(?!\d)")
                if split
                else None
            ),
            adjacent_after_term=(
                re.compile(
                    rf"\b(?:{_alternation(adjacent)})\b[\s:]*"
                    rf"(?P<span>{_NUMBER}{_NUMBER_END}\s+{_NUMBER}{_NUMBER_END})",
                    re.IGNORECASE,
                )
                if adjacent
                else None
            ),
            min_repeat_run=shape.get("minRepeatRun"),
            dose_missing_unit=dose_pattern,
            script_min_run_letters=None if script is None else int(script["minRunLetters"]),
        )
    except (AttributeError, KeyError, TypeError) as exc:
        raise ValueError(f"malformed critical-term config: {exc}") from exc


def _flag(kind: str, reason: str, text: str, start: int, end: int) -> CriticalTermFlag:
    return {"kind": kind, "reason": reason, "start": start, "end": end, "text": text[start:end]}


def _repeated_numbers(text: str, min_run: int) -> list[CriticalTermFlag]:
    flags: list[CriticalTermFlag] = []
    run: list[re.Match[str]] = []

    def _close() -> None:
        if len(run) >= min_run:
            flags.append(_flag("repeated_number", "run", text, run[0].start(), run[-1].end()))

    for token in _NUMBER_TOKEN.finditer(text):
        contiguous = (
            bool(run)
            and token.group(0).lower() == run[-1].group(0).lower()
            and _REPEAT_GAP.fullmatch(text, run[-1].end(), token.start()) is not None
        )
        if not contiguous:
            _close()
            run = []
        run.append(token)
    _close()
    return flags


def _is_foreign_letter(ch: str) -> bool:
    return ch.isalpha() and not unicodedata.name(ch, "").startswith("LATIN")


def _script_runs(text: str, min_letters: int) -> list[CriticalTermFlag]:
    """Runs of non-Latin letters, joined across the spaces between words.

    Combining signs continue a run: Malayalam vowel signs are marks, not letters, and a span
    that stopped at one would cut a word in half.
    """
    flags: list[CriticalTermFlag] = []
    start: int | None = None
    end = 0
    letters = 0

    def _close() -> None:
        if start is not None and letters >= min_letters:
            flags.append(_flag("script_run", "latin_pin", text, start, end))

    for index, ch in enumerate(text):
        if _is_foreign_letter(ch):
            if start is None:
                start = index
            end = index + 1
            letters += 1
        elif start is not None and unicodedata.category(ch).startswith("M"):
            end = index + 1
        elif start is not None and not ch.isspace():
            _close()
            start, letters = None, 0
    _close()
    return flags


def persisted_flags(flags: Iterable[CriticalTermFlag]) -> list[dict[str, Any]]:
    """*flags* for the gateway to store: positions and reasons, never the span.

    The gateway stores them in a plaintext JSON column beside encrypted text, so a span's words
    must stay out of it. A reader slices them back out of the decrypted text.
    """
    return [{key: flag[key] for key in ("kind", "reason", "start", "end")} for flag in flags]


def critical_term_flags(
    text: str,
    config: CompiledCriticalTermFlags | None,
    *,
    expects_latin_script: bool,
) -> list[CriticalTermFlag]:
    """Describe *text*. Reads it and nothing else; the text itself is never returned altered."""
    if config is None or not text:
        return []
    flags: list[CriticalTermFlag] = []
    for band in config.bands:
        for match in band.pattern.finditer(text):
            value = float(match.group("value").replace(",", ""))
            if not band.min <= value <= band.max:
                flags.append(_flag("quantity_out_of_band", band.id, text, *match.span()))
    if config.split_group is not None:
        for match in config.split_group.finditer(text):
            flags.append(_flag("fragmented_number", "split_group", text, *match.span()))
    if config.adjacent_after_term is not None:
        for match in config.adjacent_after_term.finditer(text):
            flags.append(
                _flag("fragmented_number", "adjacent_after_term", text, *match.span("span"))
            )
    if config.min_repeat_run is not None:
        flags.extend(_repeated_numbers(text, config.min_repeat_run))
    if config.dose_missing_unit is not None:
        for match in config.dose_missing_unit.finditer(text):
            flags.append(_flag("dose_missing_unit", "no_unit", text, *match.span()))
    if config.script_min_run_letters is not None and expects_latin_script:
        flags.extend(_script_runs(text, config.script_min_run_letters))
    return sorted(flags, key=lambda flag: (flag["start"], flag["end"]))

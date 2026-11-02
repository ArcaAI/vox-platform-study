"""TASK-1124 AC-6, AC-10 — critical-term flags mark a span and never touch the text.

The strings are TASK-1118 decodes of synthetic audio (macOS `say` voices reading a written
script), copied from `S*.frames.jsonl`. They are not real patients.
"""

from __future__ import annotations

import copy

import pytest

from stt.postprocessing.critical_term_flags import (
    compile_critical_term_flags,
    critical_term_flags,
)

CONFIG = {
    "quantityBands": [
        {"id": "weight_kg", "units": ["kg", "kgs", "kilo", "kilos"], "min": 2, "max": 300},
        {"id": "dose_mg", "units": ["mg"], "min": 0.01, "max": 5000},
    ],
    "numberShape": {
        "splitGroups": ["000"],
        "adjacentAfterTerms": ["weight", "height"],
        "minRepeatRun": 3,
    },
    "doseTerms": {"terms": ["diclofenac", "levothyroxine"], "units": ["mg", "mcg", "ml", "iu"]},
    "script": {"minRunLetters": 2},
}
MALAYALAM_RUN = "ലൻസ്റ്റെലാക്സ്റ്റെ"


def _flags(text: str, *, expects_latin: bool = True, config: dict | None = None) -> list[dict]:
    compiled = compile_critical_term_flags(CONFIG if config is None else config)
    return critical_term_flags(text, compiled, expects_latin_script=expects_latin)


def _kinds(text: str, **kwargs: object) -> list[str]:
    return [flag["kind"] for flag in _flags(text, **kwargs)]  # type: ignore[arg-type]


class TestCatches:
    def test_an_impossible_weight_names_its_span_and_band(self) -> None:
        text = "I lost weight, now abouts 366kg."
        [flag] = _flags(text)
        assert flag["kind"] == "quantity_out_of_band"
        assert flag["reason"] == "weight_kg"
        assert text[flag["start"] : flag["end"]] == "366kg"
        assert flag["text"] == "366kg"

    def test_a_dose_split_at_the_thousands(self) -> None:
        text = "Vitamin D6 000 IU weekly 5 more doses"
        [flag] = _flags(text)
        assert flag["kind"] == "fragmented_number"
        assert flag["reason"] == "split_group"
        assert flag["text"] == "6 000"

    def test_two_bare_numbers_after_a_context_term(self) -> None:
        [flag] = _flags("Weight 75 4")
        assert flag["kind"] == "fragmented_number"
        assert flag["reason"] == "adjacent_after_term"
        assert flag["text"] == "75 4"

    def test_a_dose_term_followed_by_a_number_with_no_unit(self) -> None:
        [flag] = _flags("Continue Diclofenac 1")
        assert flag["kind"] == "dose_missing_unit"
        assert flag["text"] == "Diclofenac 1"

    def test_a_run_of_the_same_number(self) -> None:
        kinds = _kinds("Levothyroxine 25 mcg then 15, 15, 15 after")
        assert kinds == ["repeated_number"]

    def test_a_decoder_loop_on_a_quantity(self) -> None:
        kinds = _kinds("366kg. 366kg. 366kg.")
        assert kinds.count("quantity_out_of_band") == 3
        assert kinds.count("repeated_number") == 1

    def test_foreign_script_in_a_latin_pinned_session(self) -> None:
        text = f"plan stop {MALAYALAM_RUN} takes 650"
        [flag] = _flags(text)
        assert flag["kind"] == "script_run"
        assert flag["text"] == MALAYALAM_RUN
        assert text[flag["start"] : flag["end"]] == MALAYALAM_RUN

    def test_case_is_ignored_for_units_and_terms(self) -> None:
        assert _kinds("WEIGHT 75 4") == ["fragmented_number"]
        assert _kinds("now 366 KG") == ["quantity_out_of_band"]


class TestKeeps:
    @pytest.mark.parametrize(
        "text",
        [
            "78 to 74",
            "I was around 78 kilo",
            "Weight 75 kg",
            "Weight 75",
            "Vitamin D 60,000 IU, 2 more left",
            "Vitamin D 60000 IU",
            "Diclofenac 50 mg",
            "Diclofenac gel twice daily",
            "metformin 500mg, 2.5 kg lost",
            "Vitamin B12 182 pg per ml",
            "BP 138/86, pulse 82",
            "No bone pain. No lumps.",
            "2 3 days",
            "15, 15 and 20",
            "",
        ],
    )
    def test_correct_text_raises_nothing(self, text: str) -> None:
        assert _flags(text) == []

    def test_a_decimal_is_read_whole_against_the_band(self) -> None:
        assert _flags("took 0.5 mg") == []
        assert _kinds("took 0.001 mg") == ["quantity_out_of_band"]

    def test_a_grouped_value_is_read_whole_against_the_band(self) -> None:
        assert _flags("2,000 mg") == []
        assert _kinds("9,000 mg") == ["quantity_out_of_band"]

    def test_a_unit_prefix_of_a_longer_word_is_not_the_unit(self) -> None:
        assert _flags("about 400 kgfoo") == []

    def test_foreign_script_is_not_a_contradiction_without_a_latin_pin(self) -> None:
        assert _flags(f"plan stop {MALAYALAM_RUN}", expects_latin=False) == []

    def test_a_short_foreign_run_is_below_the_configured_floor(self) -> None:
        config = {"script": {"minRunLetters": 40}}
        assert _flags(f"plan stop {MALAYALAM_RUN}", config=config) == []


class TestConfigurationIsTheOnlySourceOfRules:
    """AC-10 — no config means no flags; there is no literal band behind the row."""

    @pytest.mark.parametrize("config", [None, {}])
    def test_no_config_raises_nothing_on_the_worst_text(self, config: dict | None) -> None:
        compiled = compile_critical_term_flags(config)
        text = f"366kg Weight 75 4 D6 000 IU Diclofenac 1 15, 15, 15 {MALAYALAM_RUN}"
        assert critical_term_flags(text, compiled, expects_latin_script=True) == []

    @pytest.mark.parametrize(
        ("section", "text"),
        [
            ("quantityBands", "366kg"),
            ("doseTerms", "Diclofenac 1"),
            ("script", MALAYALAM_RUN),
        ],
    )
    def test_each_rule_is_off_when_its_section_is_absent(self, section: str, text: str) -> None:
        config = {key: value for key, value in CONFIG.items() if key != section}
        assert _flags(text, config=config) == []

    def test_the_band_comes_from_the_row(self) -> None:
        config = {"quantityBands": [{"id": "x", "units": ["kg"], "min": 2, "max": 500}]}
        assert _flags("366kg", config=config) == []

    def test_number_shape_members_are_independent(self) -> None:
        config = {"numberShape": {"splitGroups": ["000"]}}
        assert _flags("Weight 75 4", config=config) == []
        assert _flags("15, 15, 15", config=config) == []

    def test_config_is_not_mutated(self) -> None:
        before = copy.deepcopy(CONFIG)
        compile_critical_term_flags(CONFIG)
        assert CONFIG == before


class TestShape:
    def test_flags_are_ordered_and_every_span_slices_back(self) -> None:
        text = f"Weight 75 4 then 366kg and {MALAYALAM_RUN} with D6 000 IU"
        flags = _flags(text)
        assert [flag["start"] for flag in flags] == sorted(flag["start"] for flag in flags)
        assert len(flags) == 4
        for flag in flags:
            assert text[flag["start"] : flag["end"]] == flag["text"]
            assert set(flag) == {"kind", "reason", "start", "end", "text"}

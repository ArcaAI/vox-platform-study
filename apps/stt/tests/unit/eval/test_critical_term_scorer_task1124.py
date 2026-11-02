"""TASK-1124 AC-1..4, AC-11 — the offline A/B harness: scoring on saved text, and its refusal to run.

No model loads here. The strings are TASK-1118 output on synthetic audio. Not real patients.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "asr_ab_task1124.py"
spec = importlib.util.spec_from_file_location("asr_ab_task1124", SCRIPT)
assert spec is not None and spec.loader is not None
ab = importlib.util.module_from_spec(spec)
sys.modules["asr_ab_task1124"] = ab
spec.loader.exec_module(ab)

MALAYALAM = "ലക്ഷണങ്ങൾ"


class TestNonLatinFinalRate:
    def test_a_final_with_any_foreign_letter_counts(self) -> None:
        finals = ["good morning", f"My feet {MALAYALAM}", MALAYALAM, "ok"]
        assert ab.non_latin_final_rate(finals) == pytest.approx(0.5)

    def test_digits_and_punctuation_are_not_foreign(self) -> None:
        assert ab.non_latin_final_rate(["366kg. 12/10", "é accent"]) == 0.0

    def test_no_finals_is_no_measurement(self) -> None:
        assert ab.non_latin_final_rate([]) is None


class TestWordRecall:
    def test_it_is_order_free_and_counts_multiplicity(self) -> None:
        assert ab.word_recall("no no pain", "pain no") == pytest.approx(2 / 3)

    def test_speaker_prefixes_are_not_reference_words(self) -> None:
        ref = "Doctor: how are you\nPatient: fine"
        assert ab.word_recall(ref, "how are you fine") == 1.0

    def test_case_and_punctuation_do_not_count(self) -> None:
        assert ab.word_recall("Good, morning.", "good morning") == 1.0


class TestInventedLabels:
    def test_a_name_label_not_in_the_script_counts(self) -> None:
        hyp = "Dr. Kyle Klarich: hello. Dr. Malcolm Bell: yes"
        assert ab.invented_labels(hyp, "Doctor: hello") == ["Dr. Kyle Klarich", "Dr. Malcolm Bell"]

    def test_a_name_in_the_script_does_not(self) -> None:
        assert ab.invented_labels("Dr. Rao: hello", "Patient: is Dr. Rao here") == []

    def test_a_mention_without_a_colon_does_not(self) -> None:
        assert ab.invented_labels("I saw Dr. Kyle yesterday", "Doctor: hi") == []


class TestTermError:
    TERMS = ["60,000 IU", "right knee", "650 mg"]

    def test_it_counts_terms_the_decode_lost(self) -> None:
        hyp = "Vitamin D6 000 IU, right knee, takes 6 50mg"
        assert ab.term_error(self.TERMS, hyp) == pytest.approx(2 / 3)

    def test_spacing_and_case_and_grouping_are_not_errors(self) -> None:
        assert ab.term_error(["60,000 IU", "650 mg"], "60000 iu then 650MG") == 0.0

    def test_no_terms_is_no_measurement(self) -> None:
        assert ab.term_error([], "anything") is None


class TestConfidenceInterval:
    def test_it_contains_the_rate_and_stays_in_bounds(self) -> None:
        low, high = ab.wilson_interval(5, 10)
        assert 0.0 <= low < 0.5 < high <= 1.0

    def test_it_narrows_with_more_data(self) -> None:
        narrow = ab.wilson_interval(500, 1000)
        wide = ab.wilson_interval(5, 10)
        assert narrow[1] - narrow[0] < wide[1] - wide[0]

    def test_zero_trials_are_the_whole_range(self) -> None:
        assert ab.wilson_interval(0, 0) == (0.0, 1.0)


class TestFlagScoring:
    """AC-11 — catch and false-flag rates over labelled tokens."""

    def test_catch_and_false_flag_rates(self) -> None:
        labelled = [
            {"text": "abouts 366kg", "wrong": ["366kg"], "correct": []},
            {"text": "Weight 75 kg", "wrong": [], "correct": ["75 kg"]},
            {"text": "now 200 mg", "wrong": ["200 mg"], "correct": []},
        ]
        config = {"quantityBands": [{"id": "w", "units": ["kg"], "min": 0.1, "max": 300}]}
        report = ab.score_flags(labelled, config)
        assert report["wrongTokens"] == 2
        assert report["caught"] == 1
        assert report["catchRate"] == pytest.approx(0.5)
        assert report["falseFlagRate"] == 0.0

    def test_a_flag_on_a_correct_token_is_a_false_flag(self) -> None:
        labelled = [{"text": "lost 400 kg", "wrong": [], "correct": ["400 kg"]}]
        config = {"quantityBands": [{"id": "w", "units": ["kg"], "min": 0.1, "max": 300}]}
        assert ab.score_flags(labelled, config)["falseFlagRate"] == 1.0


class TestSavedFrames:
    def _frames(self, tmp_path: Path) -> Path:
        rows = [
            {"event": "status", "status": "degraded", "reason": "script_mismatch"},
            {"event": "transcript.segment", "segment": {"text": "partial", "isFinal": False}},
            {"event": "transcript.segment", "segment": {"text": "abouts 366kg", "isFinal": True}},
            {"event": "transcript.segment", "segment": {"text": MALAYALAM, "isFinal": True}},
        ]
        path = tmp_path / "S1-E1.frames.jsonl"
        path.write_text("\n".join(json.dumps(row) for row in rows), encoding="utf-8")
        return path

    def test_it_reads_finals_only(self, tmp_path: Path) -> None:
        assert ab.read_saved_finals(self._frames(tmp_path)) == ["abouts 366kg", MALAYALAM]

    def test_it_counts_script_notices(self, tmp_path: Path) -> None:
        assert ab.count_script_notices(self._frames(tmp_path)) == 1

    def test_flags_over_saved_text_leave_it_unchanged(self, tmp_path: Path) -> None:
        config = {
            "quantityBands": [{"id": "w", "units": ["kg"], "min": 0.1, "max": 300}],
            "script": {"minRunLetters": 2},
        }
        finals = ab.read_saved_finals(self._frames(tmp_path))
        before = list(finals)
        report = ab.flag_saved_finals(finals, config)
        assert finals == before
        assert report["finals"] == 2
        assert report["finalsFlagged"] == 2
        assert report["byKind"] == {"quantity_out_of_band": 1, "script_run": 1}


class TestReport:
    def test_an_arm_is_summarised_with_intervals_and_thresholds(self) -> None:
        runs = [
            {
                "case": "GEN-nv-e1",
                "script": "Doctor: good morning\nPatient: right knee",
                "terms": ["right knee"],
                "finals": ["good morning", "right knee"],
                "latencyMs": 100.0,
            }
        ]
        thresholds = {"maxNonLatinFinalRate": 0.01, "minWordRecall": 0.9, "maxInventedLabels": 0}
        summary = ab.summarise_arm("B", runs, thresholds)
        assert summary["arm"] == "B"
        assert summary["nonLatinFinalRate"] == 0.0
        assert summary["wordRecallMean"] == 1.0
        assert summary["termError"] == 0.0
        assert summary["termErrorCi95"][0] == 0.0
        assert summary["inventedLabels"] == 0
        assert summary["meetsThresholds"] is True

    def test_a_missed_threshold_is_named(self) -> None:
        runs = [
            {
                "case": "GEN-nv-e1",
                "script": "Doctor: good morning",
                "terms": [],
                "finals": [MALAYALAM],
                "latencyMs": 1.0,
            }
        ]
        thresholds = {"maxNonLatinFinalRate": 0.01, "minWordRecall": 0.9, "maxInventedLabels": 0}
        summary = ab.summarise_arm("A", runs, thresholds)
        assert summary["meetsThresholds"] is False
        assert set(summary["missed"]) == {"maxNonLatinFinalRate", "minWordRecall"}

    def test_a_transcriber_is_injected_so_the_flow_needs_no_model(self) -> None:
        calls: list[str] = []

        def fake(wav: Path) -> list[str]:
            calls.append(wav.name)
            return ["good morning"]

        cases = [
            {"case": "c1", "wav": Path("c1.wav"), "script": "Doctor: good morning", "terms": []}
        ]
        runs = ab.run_arm(cases, fake, repeats=3)
        assert calls == ["c1.wav"] * 3
        assert len(runs) == 3
        assert runs[0]["finals"] == ["good morning"]


class TestNoModelLoads:
    """OD-2 is not approved: the harness must not reach a model by accident."""

    def test_importing_it_pulls_in_no_engine(self) -> None:
        code = (
            "import sys, runpy\n"
            f"runpy.run_path({str(SCRIPT)!r}, run_name='not_main')\n"
            "bad = [m for m in sys.modules if m.startswith(('pywhispercpp', 'faster_whisper',"
            " 'ctranslate2', 'torch', 'stt.streaming.whisper_cpp_asr', 'stt.models'))]\n"
            "print(bad)\n"
            "raise SystemExit(1 if bad else 0)\n"
        )
        result = subprocess.run(
            [sys.executable, "-c", code], capture_output=True, text=True, timeout=120, check=False
        )
        assert result.returncode == 0, result.stdout + result.stderr

    def test_run_arm_refuses_without_the_recorded_approval(self, tmp_path: Path) -> None:
        result = subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                "run-arm",
                "--arm",
                "B",
                "--engine",
                "whisper_cpp",
                "--model-path",
                str(tmp_path / "absent.bin"),
                "--testdata",
                str(tmp_path),
                "--out",
                str(tmp_path / "out.json"),
            ],
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
        assert result.returncode == 2
        assert "OD-2" in result.stderr
        assert not (tmp_path / "out.json").exists()

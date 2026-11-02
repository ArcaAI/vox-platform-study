#!/usr/bin/env python
"""Offline ASR A/B on saved audio, scored for what reaches a clinical note.

Compares ASR arms on the synthetic TASK-1118 set: the share of finals holding non-Latin letters,
order-free word recall, error on labelled critical terms with confidence intervals, and invented
"Dr. Name:" labels. Overall recall hides a wrong dose, so the term line is reported beside it.

Three subcommands. Only the last touches a model:

    score-saved   score frames already recorded, as the control arm's baseline
    flags-saved   run the critical-term flags over recorded finals and count what they mark
    run-arm       decode the WAVs with one engine (needs the owner's recorded OD-2 approval)

``run-arm`` refuses to start without ``--od2-approved-by`` and ``--od2-approved-on``, and engine
imports stay inside it, so importing this file or scoring saved text cannot load a model.

Results hold for clean synthetic speech only. ``run-arm`` decodes fixed windows, not live VAD
utterances, so compare arms with each other and not with live numbers.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
import unicodedata
import wave
from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from stt.postprocessing.critical_term_flags import (  # noqa: E402
    compile_critical_term_flags,
    critical_term_flags,
)

Transcriber = Callable[[Path], list[str]]

_SPEAKER_PREFIX = re.compile(r"^\s*[A-Z][\w .'-]{0,30}:\s*", re.MULTILINE)
_WORD = re.compile(r"[^\W_]+(?:['.,][^\W_]+)*")
_DR_LABEL = re.compile(r"\b(Dr\.?\s+[A-Z][\w'-]*(?:\s+[A-Z][\w'-]*){0,2})\s*:")
#: S1-E1 is the new visit; S2-E1 and S2-E2 are the two revisit encounters.
_ENCOUNTER_OF_FRAMES = {"S1-E1": "nv-e1", "S2-E1": "rv-e1", "S2-E2": "rv-e2"}


def _is_foreign_letter(ch: str) -> bool:
    return ch.isalpha() and not unicodedata.name(ch, "").startswith("LATIN")


def non_latin_final_rate(finals: Sequence[str]) -> float | None:
    """Share of finals with at least one non-Latin letter. ``None`` when there are no finals."""
    if not finals:
        return None
    return sum(any(_is_foreign_letter(ch) for ch in final) for final in finals) / len(finals)


def _words(text: str) -> list[str]:
    return [word.lower() for word in _WORD.findall(unicodedata.normalize("NFC", text))]


def word_recall(script: str, hypothesis: str) -> float:
    """Order-free share of script words the decode holds, counting repeats."""
    reference = Counter(_words(_SPEAKER_PREFIX.sub("", script)))
    total = sum(reference.values())
    if total == 0:
        return 1.0
    return sum((reference & Counter(_words(hypothesis))).values()) / total


def invented_labels(hypothesis: str, script: str) -> list[str]:
    """``Dr. Name:`` labels in the decode whose name the script never says."""
    return [
        " ".join(match.split())
        for match in _DR_LABEL.findall(hypothesis)
        if " ".join(match.split()).lower() not in " ".join(script.split()).lower()
    ]


def _normal_term(text: str) -> str:
    """Grouping commas, case and the gap between a number and its unit are not errors."""
    joined = re.sub(r"(?<=\d),(?=\d{3})", "", text.lower())
    joined = re.sub(r"\s+", " ", joined)
    return re.sub(r"(?<=\d) (?=[a-z%])", "", joined)


def _term_present(term: str, hypothesis: str) -> bool:
    return (
        re.search(rf"(?<![\w.]){re.escape(_normal_term(term))}(?!\w)", _normal_term(hypothesis))
        is not None
    )


def term_error(terms: Sequence[str], hypothesis: str) -> float | None:
    """Share of labelled critical terms the decode lost. ``None`` when none are labelled."""
    if not terms:
        return None
    return sum(not _term_present(term, hypothesis) for term in terms) / len(terms)


def wilson_interval(successes: int, trials: int, z: float = 1.96) -> tuple[float, float]:
    """95% Wilson interval for a rate; the whole range when nothing was measured."""
    if trials == 0:
        return (0.0, 1.0)
    rate = successes / trials
    denominator = 1 + z * z / trials
    centre = (rate + z * z / (2 * trials)) / denominator
    margin = z * math.sqrt(rate * (1 - rate) / trials + z * z / (4 * trials * trials)) / denominator
    return (max(0.0, centre - margin), min(1.0, centre + margin))


def _overlaps(flags: Iterable[Mapping[str, Any]], start: int, end: int) -> bool:
    return any(flag["start"] < end and start < flag["end"] for flag in flags)


def score_flags(labelled: Sequence[Mapping[str, Any]], config: Mapping[str, Any]) -> dict[str, Any]:
    """Catch and false-flag rates over tokens labelled ``wrong`` / ``correct`` in each text."""
    compiled = compile_critical_term_flags(config)
    caught = wrong_total = false_flags = correct_total = 0
    for row in labelled:
        flags = critical_term_flags(row["text"], compiled, expects_latin_script=True)
        for token in row["wrong"]:
            start = row["text"].index(token)
            wrong_total += 1
            caught += _overlaps(flags, start, start + len(token))
        for token in row["correct"]:
            start = row["text"].index(token)
            correct_total += 1
            false_flags += _overlaps(flags, start, start + len(token))
    return {
        "wrongTokens": wrong_total,
        "caught": caught,
        "catchRate": caught / wrong_total if wrong_total else None,
        "correctTokens": correct_total,
        "falseFlags": false_flags,
        "falseFlagRate": false_flags / correct_total if correct_total else None,
    }


def _read_frames(path: Path) -> Iterable[dict[str, Any]]:
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                yield json.loads(line)


def read_saved_finals(path: Path) -> list[str]:
    """The final texts of a recorded ``*.frames.jsonl``."""
    return [
        frame["segment"]["text"]
        for frame in _read_frames(path)
        if frame.get("event") == "transcript.segment" and frame["segment"].get("isFinal")
    ]


def count_script_notices(path: Path) -> int:
    return sum(
        frame.get("event") == "status" and frame.get("reason") == "script_mismatch"
        for frame in _read_frames(path)
    )


def flag_saved_finals(finals: Sequence[str], config: Mapping[str, Any]) -> dict[str, Any]:
    """Count what the flags mark on saved finals. A latin-pinned session, as TASK-1118 ran."""
    compiled = compile_critical_term_flags(config)
    by_kind: Counter[str] = Counter()
    finals_flagged = 0
    for final in finals:
        flags = critical_term_flags(final, compiled, expects_latin_script=True)
        finals_flagged += bool(flags)
        by_kind.update(flag["kind"] for flag in flags)
    return {"finals": len(finals), "finalsFlagged": finals_flagged, "byKind": dict(by_kind)}


def run_arm(
    cases: Sequence[Mapping[str, Any]], transcribe: Transcriber, *, repeats: int
) -> list[dict[str, Any]]:
    """Decode every case ``repeats`` times. The engine is injected; this file loads none."""
    runs: list[dict[str, Any]] = []
    for case in cases:
        for _ in range(repeats):
            started = time.monotonic()
            finals = transcribe(case["wav"])
            runs.append(
                {
                    "case": case["case"],
                    "script": case["script"],
                    "terms": case["terms"],
                    "finals": finals,
                    "latencyMs": (time.monotonic() - started) * 1000,
                }
            )
    return runs


def summarise_arm(
    arm: str, runs: Sequence[Mapping[str, Any]], thresholds: Mapping[str, float]
) -> dict[str, Any]:
    """One arm's line in the report, with the thresholds it missed named."""
    finals = [final for run in runs for final in run["finals"]]
    recalls = [word_recall(run["script"], " ".join(run["finals"])) for run in runs]
    terms_total = terms_lost = 0
    invented: list[str] = []
    for run in runs:
        hypothesis = " ".join(run["finals"])
        terms_total += len(run["terms"])
        terms_lost += sum(not _term_present(term, hypothesis) for term in run["terms"])
        invented.extend(invented_labels(hypothesis, run["script"]))
    rate = non_latin_final_rate(finals)
    non_latin = sum(any(_is_foreign_letter(ch) for ch in final) for final in finals)
    recall_mean = sum(recalls) / len(recalls) if recalls else None
    missed = []
    if rate is None or rate >= thresholds["maxNonLatinFinalRate"]:
        missed.append("maxNonLatinFinalRate")
    if recall_mean is None or recall_mean < thresholds["minWordRecall"]:
        missed.append("minWordRecall")
    if len(invented) > thresholds["maxInventedLabels"]:
        missed.append("maxInventedLabels")
    return {
        "arm": arm,
        "runs": len(runs),
        "finals": len(finals),
        "nonLatinFinalRate": rate,
        "nonLatinFinalRateCi95": wilson_interval(non_latin, len(finals)),
        "wordRecallMean": recall_mean,
        "wordRecallMin": min(recalls, default=None),
        "wordRecallMax": max(recalls, default=None),
        "termError": terms_lost / terms_total if terms_total else None,
        "termErrorCi95": wilson_interval(terms_lost, terms_total),
        "inventedLabels": len(invented),
        "inventedLabelExamples": sorted(set(invented))[:10],
        "latencyMsMean": (
            sum(run["latencyMs"] for run in runs) / len(runs)
            if runs and "latencyMs" in runs[0]
            else None
        ),
        "meetsThresholds": not missed,
        "missed": missed,
    }


def _encounter_scripts(document: Mapping[str, Any]) -> dict[str, str]:
    scripts: dict[str, str] = {}
    for encounter in [*document["encounters_new_visit"], *document["encounters_revisit"]]:
        suffix = encounter["id"].split("-", 1)[1].lower()
        scripts[suffix] = encounter["transcript"]
    return scripts


def load_cases(testdata: Path, terms_file: Path | None) -> list[dict[str, Any]]:
    """One case per encounter with both a script and a WAV; terms from the TL-1 label file."""
    terms = json.loads(terms_file.read_text(encoding="utf-8")) if terms_file else {}
    cases: list[dict[str, Any]] = []
    for path in sorted(testdata.glob("*.json")):
        document = json.loads(path.read_text(encoding="utf-8"))
        if "encounters_new_visit" not in document:
            continue
        for suffix, script in _encounter_scripts(document).items():
            case = f"{path.stem}-{suffix}"
            wav = testdata / "audio" / f"{case}.wav"
            if wav.exists():
                cases.append(
                    {"case": case, "wav": wav, "script": script, "terms": terms.get(case, [])}
                )
    return cases


def _whisper_cpp_transcriber(args: argparse.Namespace) -> Transcriber:
    """The shipped adapter, as `mlen_scorecard.py` drives it, so clean-up and length guards apply."""
    # Never at import time, see the module docstring.
    from pywhispercpp.model import Model  # noqa: PLC0415

    from stt.models.base_loader import LoadedModel  # noqa: PLC0415
    from stt.pipeline.dto import AiModelFormat  # noqa: PLC0415
    from stt.streaming.whisper_cpp_asr import WhisperCppAsrAdapter  # noqa: PLC0415

    model = Model(
        model=args.model_path,
        context_params={"use_gpu": True},
        print_progress=False,
        print_realtime=False,
    )
    loaded = LoadedModel(
        model_id=args.arm,
        model_slug=args.arm,
        model=model,
        format=AiModelFormat.WHISPER_CPP,
        device="auto",
        extra={"model_path": args.model_path, "num_threads": 4},
    )
    config = type("C", (), {"language": args.language, "max_decode_window_sec": args.window_sec})()
    adapter = WhisperCppAsrAdapter(loaded, config, want_word_timestamps=False)

    def transcribe(wav: Path) -> list[str]:
        rate = _wav_rate(wav)
        finals = [
            adapter(chunk, rate)["text"].strip() for chunk in _wav_windows(wav, args.window_sec)
        ]
        return [final for final in finals if final]

    return transcribe


def _faster_whisper_transcriber(args: argparse.Namespace) -> Transcriber:
    # Never at import time, see the module docstring.
    from faster_whisper import WhisperModel  # noqa: PLC0415

    model = WhisperModel(args.model_path)

    def transcribe(wav: Path) -> list[str]:
        finals = []
        for chunk in _wav_windows(wav, args.window_sec):
            segments, _ = model.transcribe(
                chunk, language=args.language, vad_filter=args.vad_filter
            )
            finals.append(" ".join(segment.text.strip() for segment in segments).strip())
        return [final for final in finals if final]

    return transcribe


def _wav_rate(wav: Path) -> int:
    with wave.open(str(wav)) as handle:
        return handle.getframerate()


def _wav_windows(wav: Path, window_sec: float) -> list[Any]:
    import numpy as np  # noqa: PLC0415

    with wave.open(str(wav)) as handle:
        rate = handle.getframerate()
        samples = np.frombuffer(handle.readframes(handle.getnframes()), dtype=np.int16)
    audio = samples.astype(np.float32) / 32768.0
    step = max(1, int(window_sec * rate))
    return [audio[start : start + step] for start in range(0, len(audio), step)]


def _cmd_run_arm(args: argparse.Namespace) -> int:
    if not (args.od2_approved_by and args.od2_approved_on):
        print(
            "refused: OD-2 is not approved. run-arm loads a model and needs the owner's decision "
            "recorded in the TASK-1124 README, then --od2-approved-by and --od2-approved-on.",
            file=sys.stderr,
        )
        return 2
    builders = {
        "whisper_cpp": _whisper_cpp_transcriber,
        "faster_whisper": _faster_whisper_transcriber,
    }
    cases = load_cases(args.testdata, args.terms)
    runs = run_arm(cases, builders[args.engine](args), repeats=args.repeats)
    report = {
        "arm": args.arm,
        "engine": args.engine,
        "modelPath": args.model_path,
        "language": args.language,
        "windowSec": args.window_sec,
        "vadFilter": args.vad_filter,
        "od2": {"approvedBy": args.od2_approved_by, "approvedOn": args.od2_approved_on},
        "runs": runs,
    }
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


def _saved_runs(evidence: Path, testdata: Path) -> Iterable[tuple[str, Path, dict[str, Any]]]:
    """Each recorded encounter with its script: ``(run directory name, frames, run row)``."""
    for frames in sorted(evidence.glob("*/S*-E*.frames.jsonl")):
        department = frames.parent.name.split("-")[1]
        suffix = _ENCOUNTER_OF_FRAMES.get(frames.name.split(".")[0])
        script_file = testdata / f"{department}.json"
        if suffix is None or not script_file.exists():
            continue
        finals = read_saved_finals(frames)
        if not finals:
            continue
        script = _encounter_scripts(json.loads(script_file.read_text(encoding="utf-8")))[suffix]
        yield (
            frames.parent.name,
            frames,
            {"case": f"{department}-{suffix}", "script": script, "terms": [], "finals": finals},
        )


def _cmd_score_saved(args: argparse.Namespace) -> int:
    thresholds = json.loads(args.thresholds.read_text(encoding="utf-8"))
    runs = [row for _, _, row in _saved_runs(args.evidence, args.testdata)]
    notices = sum(
        count_script_notices(frames) for _, frames, _ in _saved_runs(args.evidence, args.testdata)
    )
    report = summarise_arm(args.arm, runs, thresholds) | {"scriptNotices": notices}
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


def _cmd_flags_saved(args: argparse.Namespace) -> int:
    config = json.loads(args.config.read_text(encoding="utf-8"))
    finals = [
        final
        for frames in sorted(args.evidence.glob("*/S*-E*.frames.jsonl"))
        for final in read_saved_finals(frames)
    ]
    print(json.dumps(flag_saved_finals(finals, config), ensure_ascii=False, indent=2))
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)

    score = commands.add_parser("score-saved", help="score recorded frames; loads no model")
    score.add_argument("--arm", required=True)
    score.add_argument("--evidence", type=Path, required=True)
    score.add_argument("--testdata", type=Path, required=True)
    score.add_argument("--thresholds", type=Path, required=True)
    score.set_defaults(handler=_cmd_score_saved)

    flags = commands.add_parser("flags-saved", help="flag recorded finals; loads no model")
    flags.add_argument("--evidence", type=Path, required=True)
    flags.add_argument("--config", type=Path, required=True)
    flags.set_defaults(handler=_cmd_flags_saved)

    arm = commands.add_parser("run-arm", help="decode saved audio; needs recorded OD-2 approval")
    arm.add_argument("--arm", required=True)
    arm.add_argument("--engine", choices=["whisper_cpp", "faster_whisper"], required=True)
    arm.add_argument("--model-path", required=True)
    arm.add_argument("--testdata", type=Path, required=True)
    arm.add_argument("--out", type=Path, required=True)
    arm.add_argument("--terms", type=Path, default=None, help="TL-1 labels: {case: [term, ...]}")
    arm.add_argument("--language", default="en")
    arm.add_argument("--window-sec", type=float, default=7.0)
    arm.add_argument("--repeats", type=int, default=3)
    arm.add_argument("--vad-filter", action="store_true")
    arm.add_argument("--od2-approved-by", default=None)
    arm.add_argument("--od2-approved-on", default=None)
    arm.set_defaults(handler=_cmd_run_arm)

    args = parser.parse_args(argv)
    return args.handler(args)


if __name__ == "__main__":
    raise SystemExit(main())

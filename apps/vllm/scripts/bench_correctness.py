#!/usr/bin/env python3
"""TASK-1164 AC-1 — transcription correctness of the vllm shell against a reference decoder.

EXPERIMENT SCRIPT (never shipped in the image). A clip set is a directory of
``<clip>/audio.wav`` (16 kHz mono PCM16, ≤ 30 s) + ``<clip>/transcript.txt`` (ground truth).
Clips are real clinician / speaker audio held OUTSIDE git; this script reads them by path.

Subcommands, each writing ``{clip: {"text": ..., ...}}`` JSON:

* ``shell``  — POST every clip to ``/v1/audio/transcriptions`` (``verbose_json``, so
  ``x_hope.truncation`` is recorded). Token from ``$VLLM_BENCH_TOKEN`` — never argv.
* ``hf``     — HF transformers greedy decode of the SAME checkpoint directory (the reference
  for "is vLLM decoding this checkpoint correctly"). Needs torch + transformers (the vllm
  venv has both). Respects ``CUDA_VISIBLE_DEVICES``.
* ``ct2``    — faster-whisper / CTranslate2 greedy decode (``beam_size=1``) of a CT2 sibling
  checkpoint (the decoder ``apps/stt`` runs in production).
* ``score``  — WER/CER of each hypothesis file against the ground truth, and pairwise against
  a chosen reference hypothesis; prints a table and writes JSON.

Normalisation (both WER and CER): NFC, lower-case, every Unicode punctuation char → space,
whitespace collapsed. Malayalam combining marks (category M) are kept. CER ignores spaces.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
import unicodedata
import wave
from pathlib import Path
from typing import Any

TOKEN_ENV_VARS = ("VLLM_BENCH_TOKEN", "INTERNAL_ACCESS_TOKEN")

# ── clips ───────────────────────────────────────────────────────────────────


def list_clips(clips_dir: Path) -> list[Path]:
    clips = sorted(p for p in clips_dir.iterdir() if (p / "audio.wav").is_file())
    if not clips:
        raise SystemExit(f"no <clip>/audio.wav under {clips_dir}")
    return clips


def wav_seconds(path: Path) -> float:
    with wave.open(str(path), "rb") as w:
        return w.getnframes() / w.getframerate()


def read_pcm_float(path: Path) -> Any:
    import numpy as np

    with wave.open(str(path), "rb") as w:
        if (w.getframerate(), w.getnchannels(), w.getsampwidth()) != (16000, 1, 2):
            raise SystemExit(f"{path}: need 16 kHz mono PCM16")
        frames = w.readframes(w.getnframes())
    return np.frombuffer(frames, dtype="<i2").astype("float32") / 32768.0


# ── scoring ─────────────────────────────────────────────────────────────────


def normalise(text: str) -> str:
    text = unicodedata.normalize("NFC", text).lower()
    text = "".join(" " if unicodedata.category(c).startswith("P") else c for c in text)
    return " ".join(text.split())


def edit_distance(ref: list[str], hyp: list[str]) -> int:
    prev = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        cur = [i] + [0] * len(hyp)
        for j, h in enumerate(hyp, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r != h))
        prev = cur
    return prev[-1]


def corpus_rates(pairs: list[tuple[str, str]]) -> dict[str, float]:
    """Corpus-level WER/CER (Σ errors / Σ reference units) over (reference, hypothesis)."""
    w_err = w_ref = c_err = c_ref = 0
    for ref, hyp in pairs:
        r, h = normalise(ref), normalise(hyp)
        w_err += edit_distance(r.split(), h.split())
        w_ref += max(len(r.split()), 1)
        rc, hc = list(r.replace(" ", "")), list(h.replace(" ", ""))
        c_err += edit_distance(rc, hc)
        c_ref += max(len(rc), 1)
    return {"wer": round(w_err / w_ref, 4), "cer": round(c_err / c_ref, 4)}


# ── decoders ────────────────────────────────────────────────────────────────


async def run_shell(args: argparse.Namespace) -> dict[str, Any]:
    import httpx

    # Same token lookup as bench_concurrency.py: an experiment script, not a declared env var.
    token = next((os.environ[v] for v in TOKEN_ENV_VARS if os.environ.get(v)), "")
    headers = {"X-Tenant-Id": args.tenant_id}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    out: dict[str, Any] = {}
    async with httpx.AsyncClient(base_url=args.base_url, timeout=300, headers=headers) as c:
        for clip in list_clips(args.clips):
            data = {
                "model": args.model,
                "language": args.language,
                "response_format": "verbose_json",
                "temperature": "0",
            }
            t0 = time.perf_counter()
            with open(clip / "audio.wav", "rb") as fh:
                r = await c.post(
                    "/v1/audio/transcriptions",
                    data=data,
                    files={"file": ("audio.wav", fh, "audio/wav")},
                )
            ms = (time.perf_counter() - t0) * 1000
            if r.status_code != 200:
                out[clip.name] = {"text": "", "error": r.status_code, "body": r.text[:300]}
                print(f"{clip.name}: HTTP {r.status_code} {r.text[:200]}", file=sys.stderr)
                continue
            body = r.json()
            out[clip.name] = {
                "text": body["text"],
                "latency_ms": round(ms, 1),
                "x_hope": body.get("x_hope"),
                "duration": body.get("duration"),
            }
    return out


def run_hf_cohere_asr(args: argparse.Namespace) -> dict[str, Any]:
    """HF reference for a ``cohere_asr`` checkpoint (Cohere-Transcribe), transformers' NATIVE
    classes — never the checkpoint's ``auto_map`` remote code. Greedy, punctuation on (the
    processor default), bf16 (the checkpoint's own dtype)."""
    import torch
    from transformers import CohereAsrForConditionalGeneration, CohereAsrProcessor

    processor = CohereAsrProcessor.from_pretrained(args.model_dir)
    model = CohereAsrForConditionalGeneration.from_pretrained(
        args.model_dir, torch_dtype=torch.bfloat16
    ).to("cuda")  # type: ignore[arg-type]  # transformers types .to() as a module wrapper
    model.eval()
    out: dict[str, Any] = {}
    for clip in list_clips(args.clips):
        audio = read_pcm_float(clip / "audio.wav")
        inputs = processor(
            audio, language=args.language, sampling_rate=16000, return_tensors="pt"
        ).to("cuda")
        if "input_features" in inputs:
            inputs["input_features"] = inputs["input_features"].to(torch.bfloat16)
        t0 = time.perf_counter()
        with torch.inference_mode():
            ids = model.generate(**inputs, num_beams=1, do_sample=False, max_new_tokens=900)
        text = processor.batch_decode(ids, skip_special_tokens=True)[0].strip()
        out[clip.name] = {"text": text, "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}
    return out


def run_hf(args: argparse.Namespace) -> dict[str, Any]:
    import torch

    model_type = json.loads((Path(args.model_dir) / "config.json").read_text()).get("model_type")
    if model_type == "cohere_asr":
        return run_hf_cohere_asr(args)

    from transformers import WhisperForConditionalGeneration, WhisperProcessor

    processor = WhisperProcessor.from_pretrained(args.model_dir)
    model = WhisperForConditionalGeneration.from_pretrained(
        args.model_dir, torch_dtype=torch.float16
    ).to("cuda")  # type: ignore[arg-type]  # transformers types .to() as a module wrapper
    model.eval()
    out: dict[str, Any] = {}
    for clip in list_clips(args.clips):
        audio = read_pcm_float(clip / "audio.wav")
        feats = processor(audio, sampling_rate=16000, return_tensors="pt").input_features
        t0 = time.perf_counter()
        with torch.inference_mode():
            ids = model.generate(
                feats.to("cuda", torch.float16),
                language=args.language,
                task="transcribe",
                num_beams=1,
                do_sample=False,
                max_new_tokens=440,
            )
        text = processor.batch_decode(ids, skip_special_tokens=True)[0].strip()
        out[clip.name] = {"text": text, "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}
    return out


def run_ct2(args: argparse.Namespace) -> dict[str, Any]:
    from faster_whisper import WhisperModel  # type: ignore[import-untyped]

    model = WhisperModel(args.model_dir, device="cuda", compute_type="float16")
    if args.force_multilingual:
        # CTranslate2 decides `is_multilingual` from the vocab size (≥ 51865). A
        # vocabulary-PRUNED multilingual checkpoint (the TASK-994 ml-en fine-tune: 23 641
        # tokens, language tokens kept) therefore reads as English-only and faster-whisper
        # silently forces language="en". Proxy the flag so the requested language token is
        # actually used.
        class _Multilingual:
            is_multilingual = True

            def __init__(self, inner: Any) -> None:
                self._inner = inner

            def __getattr__(self, name: str) -> Any:
                return getattr(self._inner, name)

        model.model = _Multilingual(model.model)
    out: dict[str, Any] = {}
    for clip in list_clips(args.clips):
        t0 = time.perf_counter()
        segments, _ = model.transcribe(
            str(clip / "audio.wav"),
            language=args.language,
            task="transcribe",
            beam_size=1,
            temperature=0.0,
            condition_on_previous_text=False,
            vad_filter=False,
            without_timestamps=True,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        out[clip.name] = {"text": text, "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}
    return out


def run_score(args: argparse.Namespace) -> dict[str, Any]:
    clips = list_clips(args.clips)
    truth = {c.name: (c / "transcript.txt").read_text().strip() for c in clips}
    hyps = {Path(p).stem: json.loads(Path(p).read_text()) for p in args.hyp}
    result: dict[str, Any] = {
        "clips": len(clips),
        "audio_s": round(sum(wav_seconds(c / "audio.wav") for c in clips), 1),
    }
    for name, hyp in hyps.items():
        pairs = [(truth[c], hyp.get(c, {}).get("text", "")) for c in truth]
        entry: dict[str, Any] = {"vs_truth": corpus_rates(pairs)}
        errors = sum(1 for c in truth if hyp.get(c, {}).get("error"))
        entry["errors"] = errors
        flags = [
            hyp[c].get("x_hope", {}).get("truncation")
            for c in truth
            if hyp.get(c, {}).get("x_hope")
        ]
        if flags:
            entry["truncation_suspected"] = sum(1 for f in flags if f and f.get("suspected"))
            entry["truncation_reasons"] = sorted(
                {f["reason"] for f in flags if f and f.get("reason")}
            )
            entry["finish_reasons"] = sorted(
                {
                    hyp[c]["x_hope"].get("finish_reason")
                    for c in truth
                    if hyp.get(c, {}).get("x_hope")
                }
            )
        if args.reference and args.reference in hyps and name != args.reference:
            ref = hyps[args.reference]
            entry[f"vs_{args.reference}"] = corpus_rates(
                [(ref.get(c, {}).get("text", ""), hyp.get(c, {}).get("text", "")) for c in truth]
            )
            entry["identical_clips"] = sum(
                1
                for c in truth
                if normalise(ref.get(c, {}).get("text", ""))
                == normalise(hyp.get(c, {}).get("text", ""))
            )
        result[name] = entry
    return result


def main() -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("shell", "hf", "ct2", "score"):
        s = sub.add_parser(name)
        s.add_argument("--clips", type=Path, required=True)
        s.add_argument("--output", type=Path, required=True)
        if name != "score":
            s.add_argument("--language", required=True)
    sub.choices["shell"].add_argument("--base-url", required=True)
    sub.choices["shell"].add_argument("--tenant-id", required=True)
    sub.choices["shell"].add_argument("--model", required=True, help="registered slug")
    for name in ("hf", "ct2"):
        sub.choices[name].add_argument("--model-dir", required=True)
    sub.choices["ct2"].add_argument(
        "--force-multilingual",
        action="store_true",
        help="decode a vocabulary-pruned multilingual checkpoint with the requested language",
    )
    sub.choices["score"].add_argument("--hyp", nargs="+", required=True)
    sub.choices["score"].add_argument("--reference", default=None, help="hyp file stem")
    args = p.parse_args()

    if args.cmd == "shell":
        result = asyncio.run(run_shell(args))
    elif args.cmd == "hf":
        result = run_hf(args)
    elif args.cmd == "ct2":
        result = run_ct2(args)
    else:
        result = run_score(args)
        print(json.dumps(result, indent=2, ensure_ascii=False))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""TASK-1176 D-14 spike: derive a shorter-encoder-context copy of a Whisper checkpoint (CPU only).

Recipe for N encoder positions (N = 750 -> 15 s, N = 500 -> 10 s):
  config.json               max_source_positions        1500 -> N
  preprocessor_config.json  chunk_length                30   -> N / 50   (seconds; 100 mel frames/s, conv2 stride 2)
                            n_samples                   480000 -> chunk_length * sampling_rate
                            nb_max_frames               3000 -> n_samples // hop_length  (= 2 * N)
  model.safetensors         model.encoder.embed_positions.weight  [1500, d_model] -> first N rows
Every other file is copied byte for byte. The source checkpoint is only read.

Usage: python build_variant.py --src <snapshot dir> --dst <new dir> --positions 750
       python build_variant.py --verify <dir> [--src <snapshot dir>]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil

POS_KEY = "model.encoder.embed_positions.weight"


def sha(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()[:16]


def build(src: str, dst: str, n: int) -> None:
    from safetensors import safe_open
    from safetensors.torch import save_file

    if os.path.exists(dst):
        raise SystemExit(f"refusing to overwrite {dst}")
    os.makedirs(dst)
    for name in sorted(os.listdir(src)):
        s = os.path.join(src, name)
        if name in ("model.safetensors", "config.json", "preprocessor_config.json"):
            continue
        if os.path.isdir(s):
            shutil.copytree(s, os.path.join(dst, name), symlinks=False)
        else:
            shutil.copyfile(s, os.path.join(dst, name))  # follows the HF blob symlink

    with open(os.path.join(src, "config.json")) as f:
        cfg = json.load(f)
    if cfg["max_source_positions"] < n:
        raise SystemExit("variant cannot be longer than the source")
    cfg["max_source_positions"] = n
    with open(os.path.join(dst, "config.json"), "w") as f:
        json.dump(cfg, f, indent=2)

    with open(os.path.join(src, "preprocessor_config.json")) as f:
        pre = json.load(f)
    frames_per_s = pre["sampling_rate"] // pre["hop_length"]  # 100
    if (2 * n) % frames_per_s:
        raise SystemExit("N must give a whole number of seconds (N multiple of 50)")
    pre["chunk_length"] = (2 * n) // frames_per_s
    pre["n_samples"] = pre["chunk_length"] * pre["sampling_rate"]
    pre["nb_max_frames"] = pre["n_samples"] // pre["hop_length"]
    with open(os.path.join(dst, "preprocessor_config.json"), "w") as f:
        json.dump(pre, f, indent=2)

    tensors = {}
    with safe_open(os.path.join(src, "model.safetensors"), framework="pt") as f:
        meta = f.metadata()
        for k in f.keys():
            t = f.get_tensor(k)
            if k == POS_KEY:
                t = t[:n].clone().contiguous()
            tensors[k] = t
    save_file(tensors, os.path.join(dst, "model.safetensors"), metadata=meta)
    print(json.dumps({"built": dst, "positions": n, "chunk_length": pre["chunk_length"]}))


def verify(d: str, src: str | None) -> None:
    import torch
    from safetensors import safe_open
    from transformers.models.whisper.feature_extraction_whisper import WhisperFeatureExtractor
    from transformers.models.whisper.modeling_whisper import sinusoids

    cfg = json.load(open(os.path.join(d, "config.json")))
    pre = json.load(open(os.path.join(d, "preprocessor_config.json")))
    n = cfg["max_source_positions"]
    out: dict = {"dir": d, "max_source_positions": n, "pre": {k: pre[k] for k in ("chunk_length", "n_samples", "nb_max_frames", "hop_length", "sampling_rate")}}
    checks = {
        "nb_max_frames == 2N": pre["nb_max_frames"] == 2 * n,
        "n_samples == chunk_length*sr": pre["n_samples"] == pre["chunk_length"] * pre["sampling_rate"],
    }
    fe = WhisperFeatureExtractor.from_pretrained(d)
    out["fe_loaded"] = {"chunk_length": fe.chunk_length, "n_samples": fe.n_samples, "nb_max_frames": fe.nb_max_frames}
    checks["loaded extractor agrees"] = fe.nb_max_frames == 2 * n
    import numpy as np

    feats = fe(np.zeros(16000 * 7, dtype=np.float32), sampling_rate=16000, return_tensors="np").input_features
    out["features_shape_7s"] = list(feats.shape)
    checks["7 s input pads to 2N frames"] = feats.shape[-1] == 2 * n
    feats = fe(np.zeros(16000 * 40, dtype=np.float32), sampling_rate=16000, return_tensors="np").input_features
    checks["40 s input truncates to 2N frames"] = feats.shape[-1] == 2 * n

    with safe_open(os.path.join(d, "model.safetensors"), framework="pt") as f:
        keys = list(f.keys())
        pos = f.get_tensor(POS_KEY)
        out["num_tensors"] = len(keys)
        out["pos_shape"] = list(pos.shape)
        out["pos_dtype"] = str(pos.dtype)
        checks["position table has N rows"] = pos.shape[0] == n
        ref = sinusoids(1500, pos.shape[1]).to(pos.dtype)
        out["pos_max_abs_diff_vs_sinusoids"] = float((pos.float() - ref[:n].float()).abs().max())
        if src:
            with safe_open(os.path.join(src, "model.safetensors"), framework="pt") as g:
                skeys = list(g.keys())
                checks["same tensor names as source"] = sorted(skeys) == sorted(keys)
                spos = g.get_tensor(POS_KEY)
                out["src_pos_shape"] = list(spos.shape)
                checks["rows equal source first N"] = bool(torch.equal(spos[:n], pos))
                out["src_pos_max_abs_diff_vs_sinusoids"] = float((spos.float() - ref.float()).abs().max())
                diff = []
                for k in keys:
                    if k == POS_KEY:
                        continue
                    if not torch.equal(f.get_tensor(k), g.get_tensor(k)):
                        diff.append(k)
                checks["all other tensors identical"] = not diff
    if src:
        same = []
        for name in sorted(os.listdir(src)):
            p = os.path.join(src, name)
            if os.path.isfile(p) and name not in ("model.safetensors", "config.json", "preprocessor_config.json"):
                same.append(sha(p) == sha(os.path.join(d, name)))
        checks["other files byte-identical"] = all(same)
        scfg = json.load(open(os.path.join(src, "config.json")))
        changed = sorted(k for k in set(scfg) | set(cfg) if scfg.get(k) != cfg.get(k))
        out["config_keys_changed"] = changed
        spre = json.load(open(os.path.join(src, "preprocessor_config.json")))
        out["preprocessor_keys_changed"] = sorted(k for k in set(spre) | set(pre) if spre.get(k) != pre.get(k))
    out["checks"] = checks
    out["ok"] = all(checks.values())
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--src")
    ap.add_argument("--dst")
    ap.add_argument("--positions", type=int)
    ap.add_argument("--verify")
    a = ap.parse_args()
    if a.verify:
        verify(a.verify, a.src)
    else:
        build(a.src, a.dst, a.positions)

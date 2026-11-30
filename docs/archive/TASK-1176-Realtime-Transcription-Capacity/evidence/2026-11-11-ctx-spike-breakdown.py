"""TASK-1176 D-14 spike: per-window breakdown of the accuracy decodes (CPU; counts only, no text out).

usage: python -I breakdown.py <ctx_spike.py dir> <windows.json> <ml_root> <out.json> name=path [name=path ...]
The first name is the baseline. For each engine and group: windows that differ from the baseline,
how many of those are worse / better / equal against the reference (per-window word edits),
corpus WER/CER without the windows where ANY engine hit the token limit, and the same split by window length.
"""
import glob
import json
import sys

sys.path.insert(0, sys.argv[1])
from ctx_spike import corpus, edits, norm  # noqa: E402

meta = json.load(open(sys.argv[2]))
refs, secs = {}, {}
for w in meta["accuracy"]:
    for lang in ("en", "ml"):
        refs[f"syn/{lang}/{w['id']}"] = w["ref"]
        secs[f"syn/{lang}/{w['id']}"] = w["seconds"]
for s in ("ml_short", "ml_gmasc"):
    for d in sorted(glob.glob(f"{sys.argv[3]}/{s}/*/transcript.txt")):
        refs[f"ml/ml/{s}/{d.split('/')[-2]}"] = open(d).read().strip()
engines = {}
for spec in sys.argv[5:]:
    name, path = spec.split("=", 1)
    engines[name] = json.load(open(path))["runs"][0]["results"]
names = list(engines)
base = engines[names[0]]
capped = {k for e in engines.values() for k, r in e.items() if r["finish"] == "length"}


def group(k: str) -> str:
    return k.rsplit("/", 1)[0] if k.startswith("syn/") else "/".join(k.split("/")[:3])


def bucket(k: str) -> str:
    s = secs.get(k)
    return "ml-clip" if s is None else ("1-3s" if s < 3 else "3-5s" if s < 5 else "5-7s")


out = {"capped_any_engine": len(capped), "engines": {}}
for name in names:
    res = engines[name]
    g_out = {}
    for g in sorted({group(k) for k in base}):
        keys = sorted(k for k in res if group(k) == g)
        diff = [k for k in keys if norm(res[k]["text"]) != norm(base[k]["text"])]
        worse = better = 0
        for k in diff:
            r = norm(refs[k]).split()
            a, b = edits(r, norm(base[k]["text"]).split()), edits(r, norm(res[k]["text"]).split())
            worse += b > a
            better += b < a
        keep = [k for k in keys if k not in capped]
        by_len = {}
        for bk in ("1-3s", "3-5s", "5-7s", "ml-clip"):
            ks = [k for k in keep if bucket(k) == bk]
            if ks:
                by_len[bk] = {**corpus([(refs[k], res[k]["text"]) for k in ks]),
                              "differ_from_baseline": sum(1 for k in ks if norm(res[k]["text"]) != norm(base[k]["text"]))}
        g_out[g] = {"n": len(keys), "differ_from_baseline": len(diff), "worse_vs_ref": worse, "better_vs_ref": better,
                    "same_edits_vs_ref": len(diff) - worse - better,
                    "vs_reference_without_capped": corpus([(refs[k], res[k]["text"]) for k in keep]),
                    "by_length_without_capped": by_len}
    out["engines"][name] = g_out
json.dump(out, open(sys.argv[4], "w"), indent=1)
print(json.dumps(out, indent=1))

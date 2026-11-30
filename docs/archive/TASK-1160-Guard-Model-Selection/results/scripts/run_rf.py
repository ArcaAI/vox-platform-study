"""Repo bench_response_flags.py unchanged; only its model loader is swapped for the candidate under test."""
import sys, os, types
key=sys.argv[1]; sys.argv=[sys.argv[0]]+sys.argv[2:]
import bench_response_flags as RF
from injection_eval import models as M
import guard_models as g
if key!="joint":
    M._load_joint=lambda: types.SimpleNamespace(runtime=g.load(key,int(os.environ.get("OMP_NUM_THREADS","2"))))
RF.main()

#!/usr/bin/env python3
"""TASK-1184 W7 (OD-W7-12): render out-of-band/hope-models-publish.yaml for the lab without changing what it
publishes. Only placement changes: the ~20 GiB `stage` emptyDir becomes a hostPath on lab-cpu-1's medisk
disk (/data-medisk/models-stage), the Job is pinned to lab-cpu-1, and the per-container ephemeral-storage
requests/limits go (the stage is no longer ephemeral storage). Reason: the emptyDir would land on a worker
root on local-lvm (85 %, 88 % stop rule). Clean up afterwards: rm -rf /data-medisk/models-stage on lab-cpu-1.
EMPTY THE STAGE BEFORE EVERY RUN (find /data-medisk/models-stage -mindepth 1 -delete, owner uid 10001): the job assumes an
emptyDir, and its curl --continue-at - resumes onto any file a previous run left. Measured 2026-11-21: a stale
tokenizer.json from an earlier URL was extended with the new file's tail and failed the digest check.
usage: models-publish-lab.py <hope-models-publish.yaml> > rendered.yaml"""
import sys, yaml
out = []
for d in yaml.safe_load_all(open(sys.argv[1])):
    if d and d.get('kind') == 'Job':
        t = d['spec']['template']['spec']
        t['nodeSelector'] = {'kubernetes.io/hostname': 'lab-cpu-1'}
        for v in t['volumes']:
            if v['name'] == 'stage':
                v.pop('emptyDir', None); v['hostPath'] = {'path': '/data-medisk/models-stage', 'type': 'DirectoryOrCreate'}
        for c in t.get('initContainers', []) + t['containers']:
            for k in ('requests', 'limits'):
                (c.get('resources', {}).get(k) or {}).pop('ephemeral-storage', None)
    out.append(d)
yaml.safe_dump_all(out, sys.stdout, sort_keys=False)

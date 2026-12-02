#!/bin/bash
# TASK-1184 E-15 C1 (lab-cpu-1 host): fio on one volume's host path. usage: e15-fio.sh <dir> <tag> <outdir>
# etcd recipe (E-0/E-12: 2300 B sequential writes + fdatasync, 22 MiB), 4 KiB randwrite (libaio, direct, iodepth 16, 30 s + 5 s ramp,
# 1 GiB file), 1 MiB sequential write (direct, iodepth 4, 30 s + 5 s ramp, same file). Files are reused across rounds (no regrowth).
D=$1; T=$2; O=$3; mkdir -p $O; cd $D || exit 1
fio --name=etcd --filename=$D/etcd.dat --rw=write --ioengine=sync --fdatasync=1 --bs=2300 --size=22m --output-format=json > $O/$T-etcd.json 2>$O/$T-etcd.err
fio --name=rand --filename=$D/data.dat --size=1g --rw=randwrite --bs=4k --ioengine=libaio --iodepth=16 --direct=1 --ramp_time=5 --runtime=30 --time_based --output-format=json > $O/$T-rand.json 2>$O/$T-rand.err
fio --name=seq --filename=$D/data.dat --size=1g --rw=write --bs=1m --ioengine=libaio --iodepth=4 --direct=1 --ramp_time=5 --runtime=30 --time_based --output-format=json > $O/$T-seq.json 2>$O/$T-seq.err
python3 - $O $T <<'P'
import json,sys
o,t=sys.argv[1:]
e=json.load(open(f"{o}/{t}-etcd.json"))["jobs"][0]["sync"]["lat_ns"]["percentile"]
r=json.load(open(f"{o}/{t}-rand.json"))["jobs"][0]["write"]; s=json.load(open(f"{o}/{t}-seq.json"))["jobs"][0]["write"]
p=lambda d,k: d.get(k,0)/1e6
print(f"{t} etcd_fdatasync_ms p50={p(e,'50.000000'):.2f} p99={p(e,'99.000000'):.2f} p99.9={p(e,'99.900000'):.2f} | rand4k iops={r['iops']:.0f} clat_p99_ms={p(r['clat_ns']['percentile'],'99.000000'):.2f} | seq1m MBps={s['bw']/1024:.0f}")
P

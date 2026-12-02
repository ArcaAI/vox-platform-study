#!/bin/bash
# TASK-1184 E-12 calibration, on a lab VM: etcd-guide fio (sequential 2300 B writes, fdatasync after each) for 20 s in a transient
# systemd scope with IOWriteIOPSMax=<dev> <W> (no limit for "max"); prints fdatasync p50/p99/p99.9 (ms) and IOPS. Data deleted.
# usage: e12-fiocal.sh <dir> <W...>
DIR=$1; shift; DEV=$(findmnt -no SOURCE -T $DIR); mkdir -p $DIR/e12-fio
for W in "$@"; do P=(); [ "$W" != max ] && P=(-p "IOWriteIOPSMax=$DEV $W")
  j=$(systemd-run --quiet --scope "${P[@]}" fio --name=e12cal --directory=$DIR/e12-fio --rw=write --ioengine=sync --fdatasync=1 --bs=2300 --size=64m --time_based --runtime=20 --output-format=json 2>/dev/null)
  echo "$j" | python3 -c "import json,sys,os; d=json.load(sys.stdin)['jobs'][0]; s=d['sync']['lat_ns']; p=s['percentile']; print(os.environ.get('H','?'), sys.argv[1], 'wiops=%s fdatasync p50=%.2f p99=%.2f p99.9=%.2f max=%.1f ms, write iops=%.0f, n=%d' % (sys.argv[2], p['50.000000']/1e6, p['99.000000']/1e6, p['99.900000']/1e6, s['max']/1e6, d['write']['iops'], s['N']))" "$DEV" "$W"
  rm -f $DIR/e12-fio/*; done; rmdir $DIR/e12-fio

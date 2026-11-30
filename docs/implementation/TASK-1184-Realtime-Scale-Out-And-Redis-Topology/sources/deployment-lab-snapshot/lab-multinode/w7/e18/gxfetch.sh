#!/bin/bash
# on pve-node1: gxfetch <vmid> <guest file> <local file> — copy a (binary) file out of a guest via the agent in 1 MiB chunks
# (one large guest-exec output is truncated), then compare sha256. Exit 1 on mismatch.
set -euo pipefail; V=$1; G=$2; L=$3
read -r SZ SUM < <(echo "stat -c%s '$G' | tr '\n' ' '; sha256sum '$G' | cut -d' ' -f1" | /root/gx.sh $V 60 2>/dev/null)
N=$(( (SZ + 1048575) / 1048576 )); : > "$L"
for i in $(seq 0 $(( N - 1 ))); do echo "dd if='$G' bs=1M skip=$i count=1 2>/dev/null | base64 -w0" | /root/gx.sh $V 120 2>/dev/null | base64 -d >> "$L"; done
[ "$(sha256sum "$L" | cut -d' ' -f1)" = "$SUM" ] && echo "fetched $G ($SZ B, $N chunks, sha256 ok)" || { echo "sha256 MISMATCH $G" >&2; exit 1; }

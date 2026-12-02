#!/bin/bash
# push <vmid> <dest-path>: copy stdin (any size) into a guest file through the agent, in 90 KB
# base64 chunks (one guest-exec argument is capped at 128 KB). Prints the sha256 at both ends.
set -euo pipefail
id=$1; dst=$2; t=$(mktemp); cat > "$t"
echo "rm -f /tmp/push.b64" | /root/gx.sh "$id" 20 >/dev/null 2>&1
base64 -w0 "$t" | fold -w 90000 | while read -r c || [ -n "$c" ]; do echo "printf %s '$c' >> /tmp/push.b64" | /root/gx.sh "$id" 30 >/dev/null 2>&1; done
echo "mkdir -p \"\$(dirname '$dst')\"; base64 -d /tmp/push.b64 > '$dst'; rm -f /tmp/push.b64; sha256sum '$dst'" | /root/gx.sh "$id" 30
echo "host: $(sha256sum < "$t" | cut -c1-64)"; rm -f "$t"

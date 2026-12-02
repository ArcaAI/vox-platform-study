#!/bin/bash
# relay <src-vmid> <src-path> <dst-vmid> <dst-path>: copy a secret file guest-to-guest through the
# host (root-only, 0600 at the destination). Prints only the byte count, never the content.
set -euo pipefail
b=$(echo "base64 -w0 '$2'" | /root/gx.sh "$1" 30 2>/dev/null)
[ -n "$b" ] || { echo "relay: empty source"; exit 1; }
echo "umask 077; mkdir -p \"\$(dirname '$4')\"; echo '$b' | base64 -d > '$4'; echo relayed \$(wc -c < '$4') bytes to $3:$4" | /root/gx.sh "$3" 30

#!/bin/bash
# Bundle the probe on a dev machine from a hope-v2 checkout.
# usage: build.sh <hope-v2 checkout> <out.mjs> [git-ref] [entry.ts, default probe.ts]  (E-11: consult-playback.ts)
#   without git-ref: vox-node from the checkout's BUILT dist (check dist is newer than packages/vox-node/src);
#   with git-ref:    vox-node SOURCE at that commit (git archive), bundled with the same define tsup applies
#                    (__VOX_NODE_VERSION__) and @opentelemetry/api left external (an optional dynamic import).
#   E-4 W2d re-run: build.sh <checkout> e4-probe-w2d.mjs bdc8e55d7
set -euo pipefail; H=$1; O=$2; REF=${3:-}; HERE=$(cd "$(dirname "$0")" && pwd); E="$H/node_modules/.bin/esbuild"; ENTRY="$HERE/${4:-probe.ts}"
if [ -z "$REF" ]; then
  "$E" "$ENTRY" --bundle --platform=node --target=node22 --format=esm \
    --alias:@arcaai/vox-node="$H/packages/vox-node/dist/index.mjs" --outfile="$O" --log-level=warning
else
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
  # @arcaai/types comes from the SAME ref (TASK-1184 W8 E1: the ack-stall close code and bounds live there), not
  # from the checkout's node_modules, which may be older.
  git -C "$H" archive "$REF" packages/vox-node/src packages/vox-node/package.json packages/types/src | tar x -C "$T"
  V=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["version"])' "$T/packages/vox-node/package.json")
  "$E" "$ENTRY" --bundle --platform=node --target=node22 --format=esm \
    --alias:@arcaai/vox-node="$T/packages/vox-node/src/index.ts" --alias:@arcaai/types="$T/packages/types/src/index.ts" --external:@opentelemetry/api \
    --define:__VOX_NODE_VERSION__="\"$V\"" --outfile="$O" --log-level=warning
  echo "vox-node $V @ $REF → $O"
fi

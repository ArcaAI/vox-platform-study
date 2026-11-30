# TASK-1184 W7: Node 22 (sha256 vs nodejs.org SHASUMS256) + the bundled stt-concurrency driver on lab-load.
# Bundle on a dev machine from hope-v2 (no monorepo install on lab-load):
#   node_modules/.bin/esbuild scripts/load/stt-concurrency/run.ts --bundle --platform=node --target=node22 --format=esm \
#     --alias:@arcaai/vox-node=./packages/vox-node/src/index.ts --outfile=stt-concurrency.mjs
# then tar stt-concurrency.mjs + audio/ (make-synthetic-audio.py) and bootstrap/pve/push.sh 630 /opt/loadgen/loadgen.tgz.
set -euo pipefail; exec 2>&1
cd /opt/loadgen
if ! /opt/node/bin/node --version 2>/dev/null | grep -q '^v22'; then
  curl -fsSLO https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt
  f=$(grep -oE 'node-v22\.[0-9]+\.[0-9]+-linux-x64\.tar\.xz' SHASUMS256.txt | head -1)
  curl -fsSLO "https://nodejs.org/dist/latest-v22.x/$f"
  grep " $f\$" SHASUMS256.txt | sha256sum -c -
  rm -rf /opt/node && mkdir -p /opt/node && tar -xJf "$f" -C /opt/node --strip-components=1 && rm -f "$f"
fi
/opt/node/bin/node --version
tar -xzf loadgen.tgz && ls audio | wc -l
/opt/node/bin/node stt-concurrency.mjs --help | head -2

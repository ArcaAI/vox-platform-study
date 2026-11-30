#!/bin/zsh
# usage: load.sh <lms-key> [context]. Loads ONE model into the running LM Studio as gs7-<key>.
K=$1; C=${2:-16384}; PAR=${3:-1}
while [ "$(sysctl -n kern.memorystatus_vm_pressure_level)" = "4" ]; do sleep 30; done
n=$(lms ps --json | python3 -c "import sys,json;print(sum(m.get('identifier','').startswith('gs7-') for m in json.load(sys.stdin)))")
[ "$n" = "0" ] || { echo "[REFUSED] one of my models is still loaded"; lms ps; exit 2; }
lms load "$K" --identifier "gs7-$K" -c "$C" --parallel $PAR -y && lms ps

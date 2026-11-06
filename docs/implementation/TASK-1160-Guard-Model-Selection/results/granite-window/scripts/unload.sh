#!/bin/zsh
K=$1
lms unload "gs7-$K"
sleep 2; lms ps --json | python3 -c "
import sys,json
ids=[m.get('identifier') for m in json.load(sys.stdin)]
print('loaded after unload:',ids); sys.exit(1 if 'gs7-$K' in ids else 0)"

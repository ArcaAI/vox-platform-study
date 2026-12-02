import sys
s = open('/root/e18-chain.sh').read()
def rep(a, b):
    global s
    assert s.count(a) == 1, a
    s = s.replace(a, b)
rep("set -euo pipefail\n", "# e18n2 (W8 E2/E3 node repeat, 2026-11-23): copy of e18-chain.sh (b390fa26) plus: run name e18-<run>$TAG; per-pod gateway\n"
    "# /metrics every 2 s (gwscrape.sh, Prometheus scrapes hope-api through the Service = one random pod per 15 s); Prometheus\n"
    "# range export of stt_gateway_audio_* over the run (hope-prom-range.py); count of the WARN 'Audio ack lag is high' per api log.\n"
    "set -euo pipefail\n")
rep('NAME=e18-$run; D=/root/e4/$NAME;', 'NAME=e18-$run${TAG:-}; D=/root/e4/$NAME;')
rep('  log "text load started', '  echo "systemctl reset-failed gwscrape >/dev/null 2>&1; systemd-run --quiet --collect --unit=gwscrape /root/gwscrape.sh /root/gwscrape-$NAME $(( DUR + HOLD + 900 )) 2" | /root/gx.sh 610 30 >/dev/null\n'
    '  log "gateway scraper started (per pod, 2 s)"\n  log "text load started')
rep('  rc "latency latest" > $D/latency-latest.txt || true\n',
    '  rc "latency latest" > $D/latency-latest.txt || true\n'
    '  kc "systemctl stop gwscrape; for i in \\$(seq 1 30); do systemctl is-active -q gwscrape || break; sleep 2; done; python3 /root/hope-prom-range.py $(( T0 - 60 )) $(( T1 + 60 )) 5 /root/gwprom-$NAME.json \'{__name__=~\\"stt_gateway_audio_.*\\"}\' \'hope_gateway_sessions_active\'; gzip -f /root/gwprom-$NAME.json; ls -la /root/gwscrape-$NAME.tsv.gz /root/gwprom-$NAME.json.gz" 300 > $D/gwprom.txt 2>&1 || true\n'
    '  for f in gwscrape-$NAME.tsv.gz gwprom-$NAME.json.gz; do /root/gxfetch.sh 610 /root/$f $D/${f/-$NAME/} >> $D/gwprom.txt 2>&1 || log "WARN fetch $f"; done\n')
rep('  kc "kubectl -n hope-v2 get pod -o wide --no-headers',
    '  kc "for f in /root/w8-logs/$NAME/hope-api-*.log.gz; do echo \\"\\${f##*/} \\$(zcat \\$f | grep -c \'Audio ack lag is high\')\\"; done" 60 | grep -v \'^\\[exit\' > $D/acklag-warn.txt || true\n'
    '  kc "kubectl -n hope-v2 get pod -o wide --no-headers')
open('/root/e18n2-chain.sh', 'w').write(s)

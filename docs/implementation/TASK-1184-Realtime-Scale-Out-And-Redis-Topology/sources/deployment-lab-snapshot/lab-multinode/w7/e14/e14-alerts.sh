#!/bin/bash
# lab-srv-1: alerts in a window [t0,t1] from Prometheus ALERTS: every firing series in the window with its first and last firing
# sample (15 s subquery resolution), and whether it still fires at t1. usage: e14-alerts.sh <t0> <t1>
W=$(( $2 - $1 + 15 ))
python3 /root/hope-prom.py "min_over_time((timestamp(ALERTS{alertstate=\"firing\"}))[${W}s:15s] @ $2)" | grep "{'" | sed "s/^/first /"
python3 /root/hope-prom.py "max_over_time((timestamp(ALERTS{alertstate=\"firing\"}))[${W}s:15s] @ $2)" | grep "{'" | sed "s/^/last /"
python3 /root/hope-prom.py "ALERTS{alertstate=\"firing\"} @ $2" | grep "{'" | sed "s/^/at_t1 /"

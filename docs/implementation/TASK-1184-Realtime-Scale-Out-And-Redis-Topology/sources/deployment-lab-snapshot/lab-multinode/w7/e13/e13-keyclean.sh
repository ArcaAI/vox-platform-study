#!/bin/bash
# TASK-1184 E-13: r2 (2026-11-27 ~11:50Z) delegates to e13-keyclean.py. r1 here piped HMGET/UNLINK through `valkey-cli -c`, which
# returned too few replies when keys lived on other primaries; its qualify step failed and NOTHING was deleted (e13-1-none).
exec python3 /root/e13/e13-keyclean.py "$@"

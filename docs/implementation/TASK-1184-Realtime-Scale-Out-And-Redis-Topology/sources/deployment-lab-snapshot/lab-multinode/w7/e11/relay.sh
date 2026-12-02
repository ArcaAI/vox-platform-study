#!/bin/bash
# E-11 E11-D3 relay (runs on pve-node1): DB/Vault/RDB part of the e11 backup, lab-srv-1 -> host -> lab-load, through the
# guest agents only (no SSH key), parts <= 700 KB, sha256 checked per part and end to end. Relay copies removed after.
set -euo pipefail; umask 077
B=e11-20261126T012246Z; T=/root/e11-relay; rm -rf $T; mkdir -p $T
echo "cd /root/lab-backups/$B && tar czf /root/$B.tgz pg-*.dump pg-globals.sql pg-hope-rowcounts.txt vault-file-store.tgz valkey.rdb valkey-dbsize.txt timings.txt && mkdir -p /root/$B.parts && cd /root/$B.parts && rm -f p.* && split -b 700k -d -a 3 /root/$B.tgz p. && sha256sum /root/$B.tgz && sha256sum p.* > ../$B.parts.sha && ls p.* | wc -l" | /root/gx.sh 610 120 | grep -v '^\[exit' > $T/src.txt
SRC=$(awk 'NR==1{print $1}' $T/src.txt); NP=$(tail -1 $T/src.txt); echo "source sha $SRC parts $NP"
echo "cat /root/$B.parts.sha" | /root/gx.sh 610 30 | grep -v '^\[exit' > $T/parts.sha
for f in $(awk '{print $2}' $T/parts.sha); do
  for try in 1 2 3; do echo "base64 -w0 /root/$B.parts/$f" | /root/gx.sh 610 60 | grep -v '^\[exit' | base64 -d > $T/$f 2>/dev/null || true
    [ "$(sha256sum $T/$f | cut -d' ' -f1)" = "$(grep " $f\$" $T/parts.sha | cut -d' ' -f1)" ] && break; echo "part $f retry $try"; done
done
(cd $T && sha256sum -c --quiet parts.sha) && echo "all parts OK"
cat $T/p.* > $T/$B.tgz; H=$(sha256sum $T/$B.tgz | cut -d' ' -f1); echo "host sha $H"; [ "$H" = "$SRC" ]
/root/push.sh 630 /srv/lab-backups/$B.tgz < $T/$B.tgz
D=$(echo "sha256sum /srv/lab-backups/$B.tgz; tar tzf /srv/lab-backups/$B.tgz | wc -l; chmod 600 /srv/lab-backups/$B.tgz" | /root/gx.sh 630 60 | grep -v '^\[exit'); echo "lab-load: $D"
[ "$(echo "$D" | head -1 | cut -d' ' -f1)" = "$SRC" ] && echo "RELAY VERIFIED $SRC"
rm -rf $T; echo "rm -rf /root/$B.parts /root/$B.parts.sha /root/$B.tgz" | /root/gx.sh 610 30 >/dev/null; echo RELAY-DONE

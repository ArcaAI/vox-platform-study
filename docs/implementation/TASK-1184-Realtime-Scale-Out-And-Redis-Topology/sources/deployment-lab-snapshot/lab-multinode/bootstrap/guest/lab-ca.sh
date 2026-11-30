#!/bin/bash
# TASK-1184 W7 (OD-W7-5): the lab-only internal CA. Runs on lab-srv-1 as root (via gx.sh).
# The CA key never leaves /root/lab-secrets/ca on lab-srv-1. It is NOT the ARCAAI dev estate CA
# (whose key is on VM 402); nothing it signs is trusted outside the lab.
#   lab-ca.sh init                      create the CA once (idempotent)
#   lab-ca.sh leaf <name> <san-list>    key + cert generated here, in /root/lab-secrets/tls/<name>/
#   lab-ca.sh sign <name> <san-list>    sign a CSR read on stdin (key stays on the requesting host); cert to stdout
#   lab-ca.sh cacert                    print the CA certificate (public)
set -euo pipefail
umask 077
D=/root/lab-secrets/ca; T=/root/lab-secrets/tls
mkdir -p "$D" "$T"
ext() { printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' "$1"; }
case "$1" in
  init)
    if [ ! -f "$D/ca.key" ]; then
      openssl genrsa -out "$D/ca.key" 4096 2>/dev/null
      openssl req -x509 -new -key "$D/ca.key" -sha256 -days 825 \
        -subj "/CN=HOPE Lab Internal CA (TASK-1184, lab only)" \
        -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
        -out "$D/ca.crt"
      echo "CA created"
    else echo "CA exists"; fi
    openssl x509 -in "$D/ca.crt" -noout -subject -enddate -fingerprint -sha256 ;;
  leaf)
    n=$2; san=$3; mkdir -p "$T/$n"
    openssl genrsa -out "$T/$n/private.key" 2048 2>/dev/null
    openssl req -new -key "$T/$n/private.key" -subj "/CN=$n" -out "$T/$n/req.csr"
    openssl x509 -req -in "$T/$n/req.csr" -CA "$D/ca.crt" -CAkey "$D/ca.key" -CAcreateserial \
      -days 397 -sha256 -extfile <(ext "$san") -out "$T/$n/public.crt" 2>/dev/null
    cp "$D/ca.crt" "$T/$n/ca.crt"
    openssl x509 -in "$T/$n/public.crt" -noout -subject -enddate -ext subjectAltName ;;
  sign)
    n=$2; san=$3; f=$(mktemp); cat > "$f"
    openssl x509 -req -in "$f" -CA "$D/ca.crt" -CAkey "$D/ca.key" -CAcreateserial \
      -days 397 -sha256 -extfile <(ext "$san") 2>/dev/null; rm -f "$f" ;;
  cacert) cat "$D/ca.crt" ;;
  *) echo "usage: lab-ca.sh init|leaf|sign|cacert"; exit 2 ;;
esac

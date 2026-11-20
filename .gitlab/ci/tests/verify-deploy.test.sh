#!/bin/sh
# ══════════════════════════════════════════════════════════════════════════════
# Tests for .gitlab/ci/verify-deploy.sh — the post-deploy check both CIs run.
#
# A fake `curl` on PATH serves canned bodies, so nothing leaves this machine:
#   FAKE_HEALTH   body of <api>/api/v1/health   ("" = connection refused)
#   FAKE_CONSOLE  body of <console>/login       ("" = connection refused)
#
# Guards TASK-1184 AC-1 (the new build is live) and AC-2 (the console hands the
# browser this environment's gateway origin — the BUG-101 / issue #101 check).
# Run locally:  sh .gitlab/ci/tests/verify-deploy.test.sh
# ══════════════════════════════════════════════════════════════════════════════
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/../verify-deploy.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/bin"
cat > "$WORK/bin/curl" <<'EOF'
#!/bin/sh
url=""
for a in "$@"; do case "$a" in http*) url="$a" ;; esac; done
case "$url" in
  */api/v1/health) body="${FAKE_HEALTH:-}" ;;
  *) body="${FAKE_CONSOLE:-}" ;;
esac
[ -n "$body" ] || exit 7
printf '%s' "$body"
EOF
chmod +x "$WORK/bin/curl"

FAILS=0
pass() { echo "  ok    $1"; }
fail() { echo "  FAIL  $1" >&2; FAILS=$((FAILS + 1)); }

SHA="5aeb64cc0123456789abcdef0123456789abcdef"
HEALTH_OK='{"status":"ok","version":"0.0.0-dev-2-3.5aeb64cc"}'
HEALTH_OLD='{"status":"ok","version":"0.0.0-dev-2-3.deadbeef"}'
page() { printf '<html><body><script>window.__HOPE_RUNTIME_CONFIG__=%s;</script></body></html>' "$1"; }

# run <expect-exit> <name> [VAR=value ...]
run() {
  want="$1"; name="$2"; shift 2
  set +e
  out="$(env -i PATH="$WORK/bin:/usr/bin:/bin" HOME="$WORK" \
    DEPLOY_ENV=dev CI_COMMIT_SHA="$SHA" VERIFY_TIMEOUT_S=2 VERIFY_INTERVAL_S=1 \
    "$@" sh "$SCRIPT" 2>&1)"
  got=$?
  set -e
  if [ "$got" = "$want" ]; then pass "$name"; else fail "$name (exit $got, want $want)"; printf '%s\n' "$out" | sed 's/^/        /' >&2; fi
  LAST_OUT="$out"
}

echo "verify-deploy.sh"

# AC-1: the gateway reports this commit.
run 0 "api serves this sha" VERIFY_API_URL=https://api.example.test FAKE_HEALTH="$HEALTH_OK"
run 1 "api serves an older sha" VERIFY_API_URL=https://api.example.test FAKE_HEALTH="$HEALTH_OLD"
run 1 "api never answers" VERIFY_API_URL=https://api.example.test
run 0 "tag release: version equals the tag" VERIFY_API_URL=https://api.example.test \
  CI_COMMIT_TAG=v1.2.3 FAKE_HEALTH='{"version":"1.2.3"}'
run 0 "no api url: skipped" FAKE_HEALTH="$HEALTH_OLD"
case "$LAST_OUT" in *"VERIFY_API_URL is not set"*) pass "skip says why" ;; *) fail "skip says why" ;; esac
run 1 "no api url with VERIFY_REQUIRED=true fails" VERIFY_REQUIRED=true

# AC-2: the console's runtime gateway origin.
API="VERIFY_API_URL=https://api.example.test"
run 0 "origin matches" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN=https://api.example.test FAKE_CONSOLE="$(page '{"gatewayOrigin":"https://api.example.test"}')"
run 1 "origin is another environment's (issue #101)" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN=http://192.168.112.6:32458 FAKE_CONSOLE="$(page '{"gatewayOrigin":"https://api-dev.taphuynh.dev"}')"
run 0 "same-origin expected, key absent" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN=same-origin FAKE_CONSOLE="$(page '{}')"
run 0 "same-origin expected, key empty" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN=same-origin FAKE_CONSOLE="$(page '{"gatewayOrigin":""}')"
run 1 "same-origin expected, origin set" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN=same-origin FAKE_CONSOLE="$(page '{"gatewayOrigin":"https://api.example.test"}')"
run 1 "page has no runtime config (old image)" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN=https://api.example.test FAKE_CONSOLE='<html></html>'
run 1 "console never answers" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN=https://api.example.test
run 0 "console url, empty expected origin: skipped" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  EXPECTED_GATEWAY_ORIGIN= FAKE_CONSOLE="$(page '{"gatewayOrigin":"https://anything.test"}')"
run 0 "console url, no expected origin: skipped" "$API" FAKE_HEALTH="$HEALTH_OK" VERIFY_CONSOLE_URL=https://admin.example.test \
  FAKE_CONSOLE="$(page '{"gatewayOrigin":"https://anything.test"}')"
case "$LAST_OUT" in *"EXPECTED_GATEWAY_ORIGIN is not set"*) pass "origin skip says why" ;; *) fail "origin skip says why" ;; esac
run 1 "trailing slash is not a different origin, but a different host is" "$API" FAKE_HEALTH="$HEALTH_OK" \
  VERIFY_CONSOLE_URL=https://admin.example.test EXPECTED_GATEWAY_ORIGIN=https://api.example.test/ \
  FAKE_CONSOLE="$(page '{"gatewayOrigin":"https://api.other.test"}')"
run 0 "trailing slash on the expected origin is ignored" "$API" FAKE_HEALTH="$HEALTH_OK" \
  VERIFY_CONSOLE_URL=https://admin.example.test EXPECTED_GATEWAY_ORIGIN=https://api.example.test/ \
  FAKE_CONSOLE="$(page '{"gatewayOrigin":"https://api.example.test"}')"

# The real page also carries an ESCAPED copy of the script in the RSC payload,
# after the live <script> (measured on the admin-console image, 2026-11-20).
# The check must read the live one, not the escaped copy.
rsc_page() {
  printf '<html><body><script>window.__HOPE_RUNTIME_CONFIG__=%s;</script>' "$1"
  printf '<script>self.__next_f.push([1,"{\\"dangerouslySetInnerHTML\\":{\\"__html\\":\\"window.__HOPE_RUNTIME_CONFIG__={\\\\\\"gatewayOrigin\\\\\\":\\\\\\"%s\\\\\\"};\\"}}"])</script></body></html>' "$2"
}
run 0 "real page shape: live script read, RSC copy ignored" "$API" FAKE_HEALTH="$HEALTH_OK" \
  VERIFY_CONSOLE_URL=https://admin.example.test EXPECTED_GATEWAY_ORIGIN=http://192.168.112.6:32458 \
  FAKE_CONSOLE="$(rsc_page '{"gatewayOrigin":"http://192.168.112.6:32458"}' 'http://192.168.112.6:32458')"
run 1 "real page shape: wrong origin still fails" "$API" FAKE_HEALTH="$HEALTH_OK" \
  VERIFY_CONSOLE_URL=https://admin.example.test EXPECTED_GATEWAY_ORIGIN=https://api.example.test \
  FAKE_CONSOLE="$(rsc_page '{"gatewayOrigin":"http://192.168.112.6:32458"}' 'http://192.168.112.6:32458')"
if [ -n "${REAL_LOGIN_PAGE:-}" ]; then
  run 0 "captured /login from a running console image" "$API" FAKE_HEALTH="$HEALTH_OK" \
    VERIFY_CONSOLE_URL=https://admin.example.test EXPECTED_GATEWAY_ORIGIN="$REAL_LOGIN_ORIGIN" \
    FAKE_CONSOLE="$(cat "$REAL_LOGIN_PAGE")"
fi

if [ "$FAILS" -gt 0 ]; then echo "$FAILS failed" >&2; exit 1; fi
echo "all passed"

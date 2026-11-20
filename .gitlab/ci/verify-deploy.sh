#!/bin/sh
# ══════════════════════════════════════════════════════════════════════════════
# verify-deploy.sh — did the promotion arrive, and is it wired to THIS
# environment? Run after every promote, by GitLab (.gitlab/ci/deploy.yml
# verify-*) and GitHub (.github/workflows/deploy.yml). TASK-1184.
#
# Check 1 (AC-1): the gateway's public `/api/v1/health` reports this build.
#   Untagged builds report `0.0.0-<branch-slug>.<sha8>`
#   (packages/utils/src/version-grammar.ts); a tag build may report the tag's
#   semver. Either proves the promoted digest is the one serving.
# Check 2 (AC-2): the console's browser gateway origin. The console renders
#   `window.__HOPE_RUNTIME_CONFIG__={"gatewayOrigin":...}` from its runtime env
#   CONSOLE_GATEWAY_ORIGIN (apps/admin-console/src/config/runtime-config.ts).
#   An origin that belongs to another environment is issue #101 / BUG-101:
#   the browser's streams go to the wrong gateway.
#
# Every input is a variable that DevOps sets per environment; nothing here
# names a host. A check whose variable is unset is SKIPPED with a log line —
# unless VERIFY_REQUIRED=true, which turns a missing API URL into a failure.
#
#   DEPLOY_ENV               dev | staging | prod (log only)
#   CI_COMMIT_SHA            the commit that was promoted
#   CI_COMMIT_TAG            optional; a release tag (vX.Y.Z or <SVC>-X.Y.Z)
#   VERIFY_API_URL           gateway base URL, e.g. https://api.example.com
#   VERIFY_CONSOLE_URL       console base URL, e.g. https://admin.example.com
#   VERIFY_CONSOLE_PATH      page to read (default /login)
#   EXPECTED_GATEWAY_ORIGIN  the gateway origin the browser must be told, or
#                            the word `same-origin` (the console's own host)
#   VERIFY_TIMEOUT_S         default 900
#   VERIFY_INTERVAL_S        default 15
#   VERIFY_REQUIRED          true = fail when VERIFY_API_URL is unset
# ══════════════════════════════════════════════════════════════════════════════
set -u

DEPLOY_ENV="${DEPLOY_ENV:-unknown}"
: "${CI_COMMIT_SHA:?CI_COMMIT_SHA is required}"
VERIFY_API_URL="${VERIFY_API_URL:-}"
VERIFY_CONSOLE_URL="${VERIFY_CONSOLE_URL:-}"
VERIFY_CONSOLE_PATH="${VERIFY_CONSOLE_PATH:-/login}"
VERIFY_TIMEOUT_S="${VERIFY_TIMEOUT_S:-900}"
VERIFY_INTERVAL_S="${VERIFY_INTERVAL_S:-15}"
VERIFY_REQUIRED="${VERIFY_REQUIRED:-false}"

warn() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::warning::$*"; else echo "⚠ $*"; fi
}
err() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error::$*" >&2; else echo "✗ $*" >&2; fi
}
strip_slash() { printf '%s' "$1" | sed 's:/*$::'; }

sha8="$(printf '%s' "$CI_COMMIT_SHA" | cut -c1-8 | tr '[:upper:]' '[:lower:]')"
tag_version="$(printf '%s' "${CI_COMMIT_TAG:-}" | sed -E 's/^(v|[A-Z]+-)//')"
deadline=$(( $(date +%s) + VERIFY_TIMEOUT_S ))

# ── Check 1: the gateway serves this build ──────────────────────────────────
if [ -z "$VERIFY_API_URL" ]; then
  if [ "$VERIFY_REQUIRED" = "true" ]; then
    err "$DEPLOY_ENV: VERIFY_API_URL is not set and VERIFY_REQUIRED=true."
    exit 1
  fi
  warn "$DEPLOY_ENV: VERIFY_API_URL is not set — deploy NOT verified. Set it per environment (see docs/operations/ci-cd-variables/README.md)."
  exit 0
fi

health="$(strip_slash "$VERIFY_API_URL")/api/v1/health"
echo "── $DEPLOY_ENV: waiting for $health to report .$sha8${tag_version:+ or $tag_version} (timeout ${VERIFY_TIMEOUT_S}s) ──"
reached=0; served=""
while :; do
  if body="$(curl -fsS --max-time 10 "$health" 2>/dev/null)"; then
    reached=1
    served="$(printf '%s' "$body" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')"
    case "$served" in
      *".$sha8") break ;;
    esac
    if [ -n "$tag_version" ] && [ "$served" = "$tag_version" ]; then break; fi
    echo "  serving: ${served:-?} — waiting for .$sha8"
  else
    echo "  $health not answering yet"
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo ""
    err "$DEPLOY_ENV did not report build .$sha8 within ${VERIFY_TIMEOUT_S}s."
    if [ "$reached" = "0" ]; then
      echo "  The endpoint never answered. Check that this runner can reach $VERIFY_API_URL" >&2
      echo "  (DNS, egress, tunnel) before assuming the deploy failed." >&2
    else
      echo "  The gateway kept reporting ${served:-an unreadable version}: the promotion did not" >&2
      echo "  reach the cluster, or the GitOps sync has not applied it. Check the environment's" >&2
      echo "  Argo CD Application (sync status, last operation) and its smoke-test hook." >&2
    fi
    exit 1
  fi
  sleep "$VERIFY_INTERVAL_S"
done
echo "✓ $DEPLOY_ENV gateway is serving $served"

# ── Check 2: the console tells the browser this environment's gateway ───────
if [ -z "$VERIFY_CONSOLE_URL" ]; then
  warn "$DEPLOY_ENV: VERIFY_CONSOLE_URL is not set — console gateway origin NOT checked."
  exit 0
fi
if [ -z "${EXPECTED_GATEWAY_ORIGIN:-}" ]; then
  warn "$DEPLOY_ENV: EXPECTED_GATEWAY_ORIGIN is not set — console gateway origin NOT checked. Set it to the gateway origin the browser must use, or to same-origin."
  exit 0
fi
want="$(strip_slash "$EXPECTED_GATEWAY_ORIGIN")"
[ "$want" = "same-origin" ] && want=""
page="$(strip_slash "$VERIFY_CONSOLE_URL")$VERIFY_CONSOLE_PATH"
echo "── $DEPLOY_ENV: reading the browser gateway origin from $page (want ${want:-same-origin}) ──"
while :; do
  got=""; seen=0
  if html="$(curl -fsSL --max-time 10 "$page" 2>/dev/null)"; then
    # The FIRST occurrence is the live <script>; Next.js repeats it, escaped,
    # in the RSC payload further down the page.
    cfg="$(printf '%s' "$html" | tr -d '\n' | grep -o 'window\.__HOPE_RUNTIME_CONFIG__={[^}]*}' | head -n 1 | sed 's/^window\.__HOPE_RUNTIME_CONFIG__=//')"
    if [ -n "$cfg" ]; then
      seen=1
      got="$(printf '%s' "$cfg" | sed -n 's/.*"gatewayOrigin":"\([^"]*\)".*/\1/p')"
      got="$(strip_slash "$got")"
      if [ "$got" = "$want" ]; then
        echo "✓ $DEPLOY_ENV console sends the browser to ${want:-its own origin}"
        exit 0
      fi
      echo "  console says ${got:-same-origin} — want ${want:-same-origin}"
    else
      echo "  $page has no __HOPE_RUNTIME_CONFIG__ (console older than BUG-101, or not rolled yet)"
    fi
  else
    echo "  $page not answering yet"
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo ""
    if [ "$seen" = "1" ]; then
      err "$DEPLOY_ENV console sends the browser to ${got:-its own origin}, not ${want:-its own origin}."
      echo "  Live Transcription and Consultation Scribe would stream to that gateway (issue #101)." >&2
      echo "  Fix CONSOLE_GATEWAY_ORIGIN in this environment's overlay (hope-admin-console-config)," >&2
      echo "  or EXPECTED_GATEWAY_ORIGIN in CI if the expectation is what is wrong." >&2
    else
      err "$DEPLOY_ENV console did not serve a runtime gateway origin within ${VERIFY_TIMEOUT_S}s."
    fi
    exit 1
  fi
  sleep "$VERIFY_INTERVAL_S"
done

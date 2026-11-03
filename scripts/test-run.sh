#!/bin/bash
# ============================================================================
# Managed test run (infra → services → suite → report → teardown)
# ============================================================================
# Runs a test suite end to end without leaving anything behind:
#
#   1. Check the isolated TEST infrastructure. Start it if it is down.
#   2. Check the schema is pushed/seeded. Push + seed if it is not.
#   3. Start whatever app services the suite needs, and WAIT for their health
#      endpoints (a suite that races the boot fails for the wrong reason).
#   4. Run the suite.
#   5. Print the result — BEFORE any teardown, so the summary is the last thing
#      on screen and survives a slow docker down.
#   6. Tear down ONLY what this script started. Infra that was already up when
#      the script began is left exactly as it was found.
#
# USAGE:
#   ./scripts/test-run.sh <suite> [service...] [--keep] [--no-teardown-infra]
#
# SUITES:
#   unit          Vitest unit suites            (infra: yes, services: none)
#   integration   Vitest integration suites     (infra: yes, services: none)
#   e2e           Playwright API e2e            (infra: yes, services: full stack)
#   py            every Python pytest suite     (infra: yes, services: none)
#   <service>     one Python service's pytest   (stt|text|nlp|guardrail|harness|tts)
#
# Extra positional args override the service list, e.g.:
#   ./scripts/test-run.sh integration api harness
#
# FLAGS:
#   --keep                 leave services AND infra running after the run
#   --no-teardown-infra    stop services, but leave the infra up (fast re-runs)
#
# EXIT CODE: the suite's exit code (teardown failures never mask it).
# ============================================================================

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

# 240s ceiling: the e2e full-stack default boots six services CONCURRENTLY, each
# through its own `conda run`; STT and guardrail import heavy ML stacks and, under
# that contention, routinely need well past the old 120s (measured individually on
# an idle machine: ~40s and ~55s — the concurrent run is what blows the budget).
# This only bounds the wait when a service is NOT yet healthy — a fast boot
# still exits the health loop the moment it reports ready, so success is unaffected.
READY_TIMEOUT="${TEST_RUN_TIMEOUT:-240}"
KEEP=false
TEARDOWN_INFRA=true

PY_SERVICES=(stt text nlp guardrail harness tts)

SUITE=""
SERVICES=()
for arg in "$@"; do
    [ "$arg" = "--" ] && continue
    case "$arg" in
        --keep) KEEP=true ;;
        --no-teardown-infra) TEARDOWN_INFRA=false ;;
        --help|-h) sed -n '2,38p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
        -*) echo -e "${RED}Unknown flag '$arg'.${NC}" >&2; exit 2 ;;
        *)
            if [ -z "$SUITE" ]; then SUITE="$arg"; else SERVICES+=("$arg"); fi ;;
    esac
done

if [ -z "$SUITE" ]; then
    echo -e "${RED}No suite given.${NC} One of: unit integration e2e py ${PY_SERVICES[*]}" >&2
    exit 2
fi
if [ "${#SERVICES[@]}" -gt 0 ]; then
    remapped=()
    for s in "${SERVICES[@]}"; do
        remapped+=("$s")
    done
    SERVICES=("${remapped[@]}")
fi

# ----------------------------------------------------------------------------
# Suite → command + default services
# ----------------------------------------------------------------------------
SUITE_CMD=()
DEFAULT_SERVICES=()
case "$SUITE" in
    unit)
        SUITE_CMD=(pnpm test:unit)
        DEFAULT_SERVICES=() ;;
    integration)
        SUITE_CMD=(pnpm test:integration)
        DEFAULT_SERVICES=() ;;
    e2e)
        SUITE_CMD=(pnpm test:e2e)
        # The FULL stack, worker included (TASK-869). The old comment here said
        # the isolated test infra has no Temporal so the worker could not
        # connect — true until this ticket added `temporal-test` (port 7333,
        # dedicated databases) to tests/docker-compose.test.yml. Without the
        # worker the harness dispatches durable workflows that nothing executes:
        # `task-704-generator-seam` created a job and watched it sit at PENDING
        # until it timed out, which read as a missing env flag rather than a
        # missing service.
        # Override ad-hoc by passing services, e.g. `test:e2e:managed -- api text`.
        DEFAULT_SERVICES=(api stt text guardrail nlp harness worker) ;;
    py)
        SUITE_CMD=(pnpm test:py)
        DEFAULT_SERVICES=() ;;
    stt|text|nlp|guardrail|harness|tts)
        SUITE_CMD=(pnpm "${SUITE}:test")
        DEFAULT_SERVICES=() ;;
    *)
        echo -e "${RED}Unknown suite '$SUITE'.${NC} One of: unit integration e2e py ${PY_SERVICES[*]}" >&2
        exit 2 ;;
esac

if [ "${#SERVICES[@]}" -eq 0 ]; then
    SERVICES=("${DEFAULT_SERVICES[@]+"${DEFAULT_SERVICES[@]}"}")
fi

# ----------------------------------------------------------------------------
# Track what WE started, so teardown never stops something the user had running
# ----------------------------------------------------------------------------
STARTED_INFRA=false
STARTED_SERVICES=()
SERVICE_PIDS=()
LOG_DIR="${HOPE_DEV_LOG_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/hope-dev/logs}/test-run"
SUITE_EXIT=1
TORN_DOWN=false

step() { echo -e "${CYAN}── $1 ${NC}"; }

kill_tree() {
    local pid="$1" child
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do kill_tree "$child"; done
    kill "$pid" 2>/dev/null || true
}

teardown() {
    $TORN_DOWN && return 0
    TORN_DOWN=true

    if $KEEP; then
        echo ""
        echo -e "${YELLOW}--keep given: leaving services and infra running.${NC}"
        [ "${#STARTED_SERVICES[@]}" -gt 0 ] && echo "  services: ${STARTED_SERVICES[*]}  (logs in $LOG_DIR)"
        $STARTED_INFRA && echo "  infra:    started by this run — stop with 'pnpm infra:test:down'"
        return 0
    fi

    if [ "${#SERVICE_PIDS[@]}" -gt 0 ]; then
        step "Stopping services started by this run: ${STARTED_SERVICES[*]}"
        local i p
        for i in "${!SERVICE_PIDS[@]}"; do kill_tree "${SERVICE_PIDS[$i]}"; done
        sleep 2
        for i in "${!SERVICE_PIDS[@]}"; do
            for p in $(pgrep -P "${SERVICE_PIDS[$i]}" 2>/dev/null || true); do kill -9 "$p" 2>/dev/null || true; done
            kill -9 "${SERVICE_PIDS[$i]}" 2>/dev/null || true
        done
        echo -e "  ${GREEN}stopped${NC} ${#SERVICE_PIDS[@]} service(s)"
    fi

    if $STARTED_INFRA; then
        if $TEARDOWN_INFRA; then
            step "Stopping test infrastructure started by this run"
            "$SCRIPT_DIR/start-test-infra.sh" --stop >/dev/null 2>&1 \
                && echo -e "  ${GREEN}stopped${NC} test infra" \
                || echo -e "  ${YELLOW}warn${NC} could not stop test infra cleanly"
        else
            echo -e "${YELLOW}Leaving test infra up (--no-teardown-infra).${NC}"
        fi
    fi
}
# Teardown must run on Ctrl-C too, or a cancelled run leaks a stack.
trap 'teardown; exit 130' INT TERM

echo -e "${CYAN}━━ managed test run: ${BOLD}$SUITE${NC}${CYAN} ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo "  command:  ${SUITE_CMD[*]}"
echo "  services: ${SERVICES[*]:-none}"
echo ""

# ----------------------------------------------------------------------------
# Step 1 — infrastructure
# ----------------------------------------------------------------------------
step "Step 1/5: checking test infrastructure"
if "$SCRIPT_DIR/test-doctor.sh" --infra-only >/dev/null 2>&1; then
    echo -e "  ${GREEN}already up${NC} — leaving it as found"
else
    echo "  not ready — starting test infrastructure"
    if ! "$SCRIPT_DIR/start-test-infra.sh" >/dev/null; then
        echo -e "${RED}Failed to start test infrastructure.${NC}" >&2
        exit 1
    fi
    STARTED_INFRA=true

    # Schema/seed may still be missing on a freshly created volume.
    if ! "$SCRIPT_DIR/test-doctor.sh" --infra-only >/dev/null 2>&1; then
        echo "  schema missing — running test:db:reset"
        # The PHI-ciphertext seed (packages/database/.../seed/phi-encryption.ts)
        # calls Vault Transit under .env.test's SECRETS_PROVIDER=vault, so Vault
        # (hope-vault-test) must be provisioned BEFORE the seed runs —
        # not just before app services start (Step 2 below), which never fires
        # for suites with no services (unit/integration/py/single Python
        # services). No-op when .env.test doesn't select the Vault provider.
        if ! "$SCRIPT_DIR/ensure-test-vault-creds.sh"; then
            echo -e "${RED}Failed to provision Vault credentials for the test env.${NC}" >&2
            teardown
            exit 1
        fi
        # Seeding is opt-in and defaults to RUN_SEED=none — managed
        # test runs need the full demo fixture set (media-seed.ts depends on
        # the seeded doctor row), so opt in explicitly, matching test-setup.sh.
        if ! RUN_SEED=all NODE_ENV=test pnpm test:db:reset; then
            echo -e "${RED}Failed to prepare the test database.${NC}" >&2
            teardown
            exit 1
        fi
    fi
    echo -e "  ${GREEN}infrastructure ready${NC}"
fi

# ----------------------------------------------------------------------------
# Step 2 — services
# ----------------------------------------------------------------------------
# Ports come from .env.test (test = dev + 100), never hardcoded to the dev values.
env_val() { grep -E "^$1=" "$REPO_ROOT/.env.test" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"' | tr -d "'"; }
# The isolated gateway's port (TASK-869). Test API + 1; overridable so a second
# managed run on the same host can move it.
ISOLATED_API_PORT="${ISOLATED_API_PORT:-8969}"

port_for() {
    local v
    case "$1" in
        api)       v="$(env_val API_PORT)";       echo "${v:-8968}" ;;
        api-isolated) echo "$ISOLATED_API_PORT" ;;
        admin)     v="$(env_val ADMIN_PORT)";     echo "${v:-5276}" ;;
        stt)       v="$(env_val STT_PORT)";       echo "${v:-8961}" ;;
        text)      v="$(env_val TEXT_PORT)";       echo "${v:-8962}" ;;
        guardrail) v="$(env_val GUARDRAIL_PORT)"; echo "${v:-8963}" ;;
        nlp)       v="$(env_val NLP_PORT)";       echo "${v:-8964}" ;;
        tts)       v="$(env_val TTS_PORT)";       echo "${v:-8965}" ;;
        harness)   v="$(env_val HARNESS_PORT)";   echo "${v:-8966}" ;;
        worker)    echo "" ;;
    esac
}
health_path_for() {
    case "$1" in guardrail) echo "/api/health" ;; worker) echo "" ;; *) echo "/api/v1/health" ;; esac
}

if [ "${#SERVICES[@]}" -eq 0 ]; then
    step "Step 2/5: no app services required for this suite"
else
    # Services run SECRETS_PROVIDER=vault and fail closed if .env.test's AppRole
    # creds are stale (e.g. hope-vault-test was recreated → new role_id). Auto-mint
    # fresh creds so the API boots — nobody re-provisions role_id/secret_id by
    # hand. No-op when .env.test does not select the Vault provider. Idempotent
    # with the Step 1 call above (cheap re-run, harmless if both fire).
    step "Step 2/5: ensuring Vault creds + starting services (${SERVICES[*]})"
    if ! "$SCRIPT_DIR/ensure-test-vault-creds.sh"; then
        echo -e "${RED}Failed to provision Vault credentials for the test env.${NC}" >&2
        teardown
        exit 1
    fi
    mkdir -p "$LOG_DIR" && chmod 700 "$LOG_DIR"
    for svc in "${SERVICES[@]}"; do
        port="$(port_for "$svc")"
        if [ -n "$port" ] && lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then
            echo -e "${RED}  port $port is already bound — refusing to start '$svc'.${NC}" >&2
            echo "  This is a TEST port (dev runs 100 lower); something already owns it —" >&2
            echo "  most likely an earlier test run. Clear it with 'pnpm stack:test:down'." >&2
            teardown
            exit 1
        fi
        log="$LOG_DIR/$svc.log"
        : > "$log"
        "$SCRIPT_DIR/start-test-app.sh" "$svc" >>"$log" 2>&1 &
        SERVICE_PIDS+=("$!")
        STARTED_SERVICES+=("$svc")
        echo "  spawned $svc (pid $!) → $log"
    done

    # ISOLATED GATEWAY (TASK-869). A second api process whose BOOT-time settings
    # differ from the shared one: throttling ON, TEXT_URL at the e2e stub. Two
    # specs need exactly that and cannot have it on the shared gateway —
    # throttling would 429 the login helpers every other spec uses, and a stubbed
    # TEXT_URL would break every spec that needs the real service. Both values are
    # read once at boot, so no per-spec override exists; a second process is the
    # mechanism, and `dependencies` in playwright.config.ts keeps its specs off
    # the shared workers.
    if [ "$SUITE" = "e2e" ] && [[ " ${SERVICES[*]} " == *" api "* ]]; then
        if lsof -nP -iTCP:"$ISOLATED_API_PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
            echo -e "${RED}  port $ISOLATED_API_PORT is already bound — refusing to start the isolated gateway.${NC}" >&2
            teardown
            exit 1
        fi
        # Both gateways clean and compile into the same apps/api/dist. Started together,
        # one deletes files the other is loading, so the second waits for the first.
        api_deadline=$(( SECONDS + READY_TIMEOUT ))
        until [ "$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 \
            "http://localhost:$(port_for api)$(health_path_for api)" 2>/dev/null)" = "200" ]; do
            if [ "$SECONDS" -ge "$api_deadline" ]; then
                echo -e "${RED}  api never became healthy; not starting the isolated gateway.${NC}" >&2
                tail -n 20 "$LOG_DIR/api.log" >&2 || true
                teardown
                exit 1
            fi
            sleep 3
        done
        log="$LOG_DIR/api-isolated.log"
        : > "$log"
        "$SCRIPT_DIR/start-test-app.sh" api --isolated >>"$log" 2>&1 &
        SERVICE_PIDS+=("$!")
        STARTED_SERVICES+=("api-isolated")
        echo "  spawned api-isolated (pid $!) → $log"
    fi

    step "Step 3/5: waiting for services to become healthy (timeout ${READY_TIMEOUT}s)"
    deadline=$(( SECONDS + READY_TIMEOUT ))
    pending=("${STARTED_SERVICES[@]}")
    while [ "${#pending[@]}" -gt 0 ] && [ "$SECONDS" -lt "$deadline" ]; do
        still=()
        for svc in "${pending[@]}"; do
            port="$(port_for "$svc")"; path="$(health_path_for "$svc")"
            if [ -z "$port" ] || [ -z "$path" ]; then continue; fi
            code="$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 \
                "http://localhost:$port$path" 2>/dev/null)" || code="000"
            if [ "${code:0:1}" = "2" ] || [ "${code:0:1}" = "3" ]; then
                echo -e "  ${GREEN}ready${NC} $svc (http://localhost:$port$path → $code)"
            else
                still+=("$svc")
            fi
        done
        pending=("${still[@]+"${still[@]}"}")
        [ "${#pending[@]}" -gt 0 ] && sleep 3
    done
    if [ "${#pending[@]}" -gt 0 ]; then
        echo -e "${RED}  services never became healthy: ${pending[*]}${NC}" >&2
        for svc in "${pending[@]}"; do
            echo -e "${YELLOW}  --- last 20 lines of $svc ---${NC}" >&2
            tail -n 20 "$LOG_DIR/$svc.log" >&2 || true
        done
        teardown
        exit 1
    fi
fi

# ----------------------------------------------------------------------------
# Step 3.9 — test-only variables the SUITE reads (TASK-869)
# ----------------------------------------------------------------------------
# A managed run starts the whole stack, so a spec that needs the stack must RUN,
# not skip. These variables are what the specs read to decide that, and nothing
# used to set them — so the managed suite quietly skipped 14 tests it was
# perfectly capable of running.
#
# WHY EXPORTING HERE WORKS, and where it would not: `pnpm test:e2e` is
# `dotenv -e .env.test -- playwright test` with NO `-o`, so ambient env wins for
# the Playwright process. The SERVICE launchers (`start-test-app.sh`) use
# `dotenv -o`, where `.env.test` wins instead — which is exactly why a variable
# the SERVICE must see (`TEXT_URL`, `RATE_LIMIT_ENABLED`) can never be set from
# here, and gets its own gateway instead (see the isolated-gateway project).
# Everything below is read by the TEST process only.
if [ "$SUITE" = "e2e" ]; then
    # ONE consolidated harness switch (the owner's directive). `TASK711_E2E_FULL`
    # was a second flag doing the same job and is gone.
    export HARNESS_E2E_FULL="${HARNESS_E2E_FULL:-1}"

    # The isolated gateway's address + the two settings its specs assert on. The
    # SPECS read these; the shared services never see them (they load `.env.test`
    # with `dotenv -o`, so `RATE_LIMIT_ENABLED` stays false there — which is the
    # point).
    export E2E_ISOLATED_API_URL="${E2E_ISOLATED_API_URL:-http://localhost:$ISOLATED_API_PORT/api/v1}"
    export RATE_LIMIT_ENABLED=true
    export E2E_TEXT_STUB=1
    export E2E_TEXT_URL="${E2E_TEXT_URL:-http://127.0.0.1:8992}"

    # The gateway resolves INTERNAL_ACCESS_TOKEN through SecretsService (Vault),
    # seeded from THIS file's value by ensure-test-vault-creds.sh — so the value
    # a spec must present as `X-Service-Token` is `.env.test`'s own. Derived, never
    # duplicated: a second literal would drift the moment one side rotates.
    # (`TEXT_SERVICE_TOKEN` until TASK-888 retired it — `InternalServiceTokenGuard`
    # resolves the shared token for `service=text` now.)
    if [ -z "${E2E_INTERNAL_ACCESS_TOKEN:-}" ]; then
        E2E_INTERNAL_ACCESS_TOKEN="$(grep -E '^INTERNAL_ACCESS_TOKEN=' "$REPO_ROOT/.env.test" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"'"'"'')"
        export E2E_INTERNAL_ACCESS_TOKEN
    fi
fi

# ----------------------------------------------------------------------------
# Step 4 — run the suite
# ----------------------------------------------------------------------------
step "Step 4/5: running suite — ${SUITE_CMD[*]}"
echo ""
"${SUITE_CMD[@]}"
SUITE_EXIT=$?
echo ""

# ----------------------------------------------------------------------------
# Step 5 — report BEFORE teardown
# ----------------------------------------------------------------------------
echo -e "${CYAN}━━ result ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
printf '  %-14s %s\n' "suite:" "$SUITE"
printf '  %-14s %s\n' "command:" "${SUITE_CMD[*]}"
printf '  %-14s %s\n' "services:" "${STARTED_SERVICES[*]:-none}"
printf '  %-14s %s\n' "infra:" "$($STARTED_INFRA && echo 'started by this run' || echo 'pre-existing, untouched')"
if [ "$SUITE_EXIT" -eq 0 ]; then
    printf "  %-14s ${GREEN}PASSED${NC} (exit 0)\n" "outcome:"
else
    printf "  %-14s ${RED}FAILED${NC} (exit %s)\n" "outcome:" "$SUITE_EXIT"
    [ "${#STARTED_SERVICES[@]}" -gt 0 ] && printf '  %-14s %s\n' "logs:" "$LOG_DIR"
fi
echo -e "${CYAN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

step "Step 5/5: teardown"
teardown

exit "$SUITE_EXIT"

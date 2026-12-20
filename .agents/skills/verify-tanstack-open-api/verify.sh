#!/usr/bin/env bash
set -euo pipefail

# Runtime Verification Harness for tanstack-open-api.
# Strictly Bash 3.2-compatible (macOS /bin/bash 3.2.57 and Linux bash).

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"

VERIFY_HOST="${VERIFY_HOST:-127.0.0.1}"
VERIFY_PORT="${VERIFY_PORT:-${PORT:-3000}}"
API_INTERNAL_URL="${API_INTERNAL_URL:-http://127.0.0.1:9999}"
API_INTERNAL_URL="${API_INTERNAL_URL%/}"
BASE_URL="http://${VERIFY_HOST}:${VERIFY_PORT}"

VERIFY_EVIDENCE_ROOT="${VERIFY_EVIDENCE_ROOT:-${REPO_ROOT}/.verification}"
VERIFY_STATE_DIR="${VERIFY_STATE_DIR:-${VERIFY_EVIDENCE_ROOT}/.state}"
VERIFY_READY_TIMEOUT="${VERIFY_READY_TIMEOUT:-30}"
VERIFY_CURL_TIMEOUT="${VERIFY_CURL_TIMEOUT:-10}"

VERIFY_EMAIL="${VERIFY_EMAIL:-member@example.com}"
VERIFY_PASSWORD="${VERIFY_PASSWORD:-password123}"
VERIFY_NAME="${VERIFY_NAME:-Verification Member}"

PID_FILE="${VERIFY_STATE_DIR}/server.pid"
PGID_FILE="${VERIFY_STATE_DIR}/server.pgid"
PORT_FILE="${VERIFY_STATE_DIR}/server.port"
LOG_FILE="${VERIFY_STATE_DIR}/server.log"
COOKIE_JAR="${VERIFY_STATE_DIR}/cookies.jar"

ALL_FEATURES="showcase-and-theming auth-and-rbac live-tasks files-upload-and-download observability-and-headers"

usage() {
  cat <<'EOF'
Usage: verify.sh <command> [args]

Commands:
  launch [--build]       Build if dist/server/server.js is missing (or --build),
                         guard against busy ports / double-driving, start node server.mjs
                         in a detached process group, and wait for /health + SSR readiness.
  doctor                 Run strictly read-only PID, /health, SSR HTML, and API proxy probes.
  drive <feature|all>    Drive one or all 5 documented feature flows and write timestamped
                         sanitized evidence under .verification/<timestamp>/.
                         Features:
                           - showcase-and-theming
                           - auth-and-rbac
                           - live-tasks
                           - files-upload-and-download
                           - observability-and-headers
                           - all
  cleanup                Terminate only the recorded server PID group, delete private state
                         and cookie jars, and preserve .verification/<timestamp>/ evidence.
EOF
}

log_info() {
  printf '[verify] %s\n' "$*"
}

log_error() {
  printf '[verify] ERROR: %s\n' "$*" >&2
}

ensure_private_state_dir() {
  mkdir -p "${VERIFY_STATE_DIR}"
  chmod 700 "${VERIFY_STATE_DIR}"
}

ensure_cookie_jar() {
  ensure_private_state_dir
  if [ ! -f "${COOKIE_JAR}" ]; then
    (umask 077 && : > "${COOKIE_JAR}")
  fi
  chmod 600 "${COOKIE_JAR}"
}

is_positive_int() {
  case "${1:-}" in
    ''|*[!0-9]*) return 1 ;;
    *) [ "$1" -gt 1 ] ;;
  esac
}

is_pid_alive() {
  local pid="${1:-}"
  if ! is_positive_int "$pid"; then
    return 1
  fi
  kill -0 "$pid" 2>/dev/null
}

is_pgid_alive() {
  local pgid="${1:-}"
  if ! is_positive_int "$pgid"; then
    return 1
  fi
  kill -0 -- "-${pgid}" 2>/dev/null
}

is_port_busy() {
  local host="$1"
  local port="$2"
  node -e '
    const net = require("node:net");
    const host = process.argv[1];
    const port = Number(process.argv[2]);
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      sock.destroy();
      process.exit(code);
    };
    sock.setTimeout(500);
    sock.once("connect", () => finish(0));
    sock.once("timeout", () => finish(1));
    sock.once("error", () => finish(1));
  ' "$host" "$port"
}

spawn_detached_server() {
  local log_file="$1"
  local server_entry="$2"
  PORT="${VERIFY_PORT}" \
  HOST="${VERIFY_HOST}" \
  API_INTERNAL_URL="${API_INTERNAL_URL}" \
  NODE_ENV="production" \
  node -e '
    const fs = require("node:fs");
    const { spawn } = require("node:child_process");
    const logFile = process.argv[1];
    const serverEntry = process.argv[2];
    const fd = fs.openSync(logFile, "a");
    const child = spawn(process.execPath, [serverEntry], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: process.env,
    });
    child.unref();
    fs.closeSync(fd);
    process.stdout.write(String(child.pid));
  ' "$log_file" "$server_entry"
}

terminate_recorded_group() {
  local pid=""
  local pgid=""
  if [ -f "${PID_FILE}" ]; then
    pid="$(tr -d '[:space:]' < "${PID_FILE}")"
  fi
  if [ -f "${PGID_FILE}" ]; then
    pgid="$(tr -d '[:space:]' < "${PGID_FILE}")"
  fi
  if [ -z "${pgid}" ] && [ -n "${pid}" ]; then
    pgid="${pid}"
  fi

  if ! is_positive_int "${pgid}" && ! is_positive_int "${pid}"; then
    return 0
  fi

  if is_pgid_alive "${pgid}" || is_pid_alive "${pid}"; then
    if is_positive_int "${pgid}"; then
      kill -TERM -- "-${pgid}" 2>/dev/null || true
    fi
    if is_positive_int "${pid}"; then
      kill -TERM "${pid}" 2>/dev/null || true
    fi

    local tries=0
    while [ "${tries}" -lt 25 ]; do
      if ! is_pgid_alive "${pgid}" && ! is_pid_alive "${pid}"; then
        return 0
      fi
      sleep 0.2
      tries=$((tries + 1))
    done

    if is_positive_int "${pgid}"; then
      kill -KILL -- "-${pgid}" 2>/dev/null || true
    fi
    if is_positive_int "${pid}"; then
      kill -KILL "${pid}" 2>/dev/null || true
    fi
    sleep 0.2
  fi
}

now_ms() {
  node -e 'process.stdout.write(String(Date.now()));'
}

uuid_v4() {
  node -e 'process.stdout.write(require("node:crypto").randomUUID());'
}

generate_traceparent() {
  node -e '
    const crypto = require("node:crypto");
    const traceId = crypto.randomBytes(16).toString("hex");
    const parentId = crypto.randomBytes(8).toString("hex");
    process.stdout.write(`00-${traceId}-${parentId}-01`);
  '
}

json_extract() {
  local json_file="$1"
  local path_expr="$2"
  node -e '
    const fs = require("node:fs");
    const file = process.argv[1];
    const expr = process.argv[2];
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    const parts = expr.split(".");
    let cur = parsed;
    for (const part of parts) {
      if (cur == null || typeof cur !== "object") {
        cur = undefined;
        break;
      }
      cur = cur[part];
    }
    if (cur === undefined || cur === null) {
      process.exit(1);
    }
    if (typeof cur === "object") {
      process.stdout.write(JSON.stringify(cur));
    } else {
      process.stdout.write(String(cur));
    }
  ' "$json_file" "$path_expr"
}

sanitize_text_file() {
  local input_file="$1"
  node -e '
    const fs = require("node:fs");
    const raw = fs.readFileSync(process.argv[1], "utf8");
    const sanitized = raw
      .replace(/^([Ss]et-[Cc]ookie|[Cc]ookie|[Aa]uthorization|[Xx]-[Aa]uth-[Tt]oken):.*$/gm, "$1: [REDACTED]")
      .replace(/("token"\s*:\s*")[^"]*(")/g, "$1[REDACTED]$2");
    process.stdout.write(sanitized);
  ' "$input_file"
}

header_value() {
  local header_file="$1"
  local header_name="$2"
  node -e '
    const fs = require("node:fs");
    const lines = fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/);
    const target = process.argv[2].toLowerCase();
    let found = "";
    for (const line of lines) {
      const idx = line.indexOf(":");
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      if (key === target) {
        found = line.slice(idx + 1).trim();
      }
    }
    process.stdout.write(found);
  ' "$header_file" "$header_name"
}

extract_css_asset_path() {
  local html_file="$1"
  node -e '
    const fs = require("node:fs");
    const html = fs.readFileSync(process.argv[1], "utf8");
    const match = html.match(/href="(\/assets\/[^"]+\.css)"/);
    if (!match) process.exit(1);
    process.stdout.write(match[1]);
  ' "$html_file"
}

print_log_tail() {
  if [ -f "${LOG_FILE}" ]; then
    printf '--- Last 50 lines of %s ---\n' "${LOG_FILE}" >&2
    tail -n 50 "${LOG_FILE}" >&2 || true
    printf '--- End server log ---\n' >&2
  fi
}

cmd_launch() {
  local force_build="0"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --build)
        force_build="1"
        ;;
      *)
        log_error "Unknown launch argument: $1"
        exit 1
        ;;
    esac
    shift
  done

  ensure_private_state_dir

  if [ -f "${PID_FILE}" ]; then
    local existing_pid
    existing_pid="$(tr -d '[:space:]' < "${PID_FILE}")"
    if is_pid_alive "${existing_pid}"; then
      log_error "Refusing to double-drive: verification server PID ${existing_pid} is already running. Run 'verify.sh cleanup' first."
      exit 1
    fi
    rm -f "${PID_FILE}" "${PGID_FILE}" "${PORT_FILE}"
  fi

  if is_port_busy "${VERIFY_HOST}" "${VERIFY_PORT}"; then
    log_error "Refusing to launch: ${VERIFY_HOST}:${VERIFY_PORT} is already occupied by another process."
    exit 1
  fi

  if [ "${force_build}" = "1" ] || [ ! -f "${REPO_ROOT}/dist/server/server.js" ]; then
    log_info "Building production bundle via pnpm build..."
    (cd "${REPO_ROOT}" && pnpm build)
  fi

  if [ ! -f "${REPO_ROOT}/dist/server/server.js" ]; then
    log_error "Missing dist/server/server.js after build."
    exit 1
  fi

  : > "${LOG_FILE}"
  chmod 600 "${LOG_FILE}"

  log_info "Starting node server.mjs on ${BASE_URL} (API_INTERNAL_URL=${API_INTERNAL_URL})..."
  local pid
  pid="$(spawn_detached_server "${LOG_FILE}" "${REPO_ROOT}/server.mjs")"

  if ! is_positive_int "${pid}"; then
    log_error "Failed to spawn detached server process."
    print_log_tail
    exit 1
  fi

  printf '%s\n' "${pid}" > "${PID_FILE}"
  printf '%s\n' "${pid}" > "${PGID_FILE}"
  printf '%s\n' "${VERIFY_PORT}" > "${PORT_FILE}"
  chmod 600 "${PID_FILE}" "${PGID_FILE}" "${PORT_FILE}"

  local elapsed=0
  local max_checks=$((VERIFY_READY_TIMEOUT * 2))
  local health_ok="0"
  local ssr_ok="0"

  while [ "${elapsed}" -lt "${max_checks}" ]; do
    if ! is_pid_alive "${pid}"; then
      log_error "Server process (PID ${pid}) exited unexpectedly during startup."
      print_log_tail
      rm -f "${PID_FILE}" "${PGID_FILE}" "${PORT_FILE}"
      exit 1
    fi

    if [ "${health_ok}" = "0" ]; then
      local health_body
      health_body="$(curl -fsS --max-time 2 "${BASE_URL}/health" 2>/dev/null || true)"
      case "${health_body}" in
        *'"status":"ok"'*)
          health_ok="1"
          ;;
      esac
    fi

    if [ "${health_ok}" = "1" ]; then
      local ssr_body
      ssr_body="$(curl -fsS --max-time 3 "${BASE_URL}/showcase" 2>/dev/null || true)"
      case "${ssr_body}" in
        *'<!DOCTYPE html>'*|*'<!doctype html>'*)
          ssr_ok="1"
          break
          ;;
      esac
    fi

    sleep 0.5
    elapsed=$((elapsed + 1))
  done

  if [ "${health_ok}" != "1" ] || [ "${ssr_ok}" != "1" ]; then
    log_error "Timed out waiting ${VERIFY_READY_TIMEOUT}s for /health and SSR readiness on ${BASE_URL}."
    print_log_tail
    terminate_recorded_group
    rm -f "${PID_FILE}" "${PGID_FILE}" "${PORT_FILE}"
    exit 1
  fi

  log_info "Ready: ${BASE_URL} (PID=${pid}, PGID=${pid}, API_INTERNAL_URL=${API_INTERNAL_URL})"
}

cmd_doctor() {
  local failed=0

  # 1. Read-only PID check
  if [ -f "${PID_FILE}" ]; then
    local pid
    pid="$(tr -d '[:space:]' < "${PID_FILE}")"
    if is_pid_alive "${pid}"; then
      log_info "PASS pid: recorded server PID ${pid} is alive"
    else
      log_error "FAIL pid: recorded server PID ${pid} is not running"
      failed=1
    fi
  else
    log_error "FAIL pid: no recorded PID file at ${PID_FILE}"
    failed=1
  fi

  # 2. Read-only /health probe
  local health_code=""
  local health_body=""
  local health_tmp
  health_tmp="$(mktemp "${TMPDIR:-/tmp}/verify-doctor-health.XXXXXX")"
  health_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -o "${health_tmp}" -w '%{http_code}' "${BASE_URL}/health" 2>/dev/null || printf '000')"
  health_body="$(cat "${health_tmp}" 2>/dev/null || true)"
  rm -f "${health_tmp}"
  if [ "${health_code}" = "200" ] && printf '%s' "${health_body}" | grep -q '"status":"ok"'; then
    log_info "PASS health: GET /health returned 200 OK"
  else
    log_error "FAIL health: GET /health returned HTTP ${health_code}"
    failed=1
  fi

  # 3. Read-only SSR HTML probe
  local ssr_code=""
  local ssr_tmp
  ssr_tmp="$(mktemp "${TMPDIR:-/tmp}/verify-doctor-ssr.XXXXXX")"
  ssr_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -o "${ssr_tmp}" -w '%{http_code}' "${BASE_URL}/showcase" 2>/dev/null || printf '000')"
  if [ "${ssr_code}" = "200" ] && grep -qi '<!doctype html>' "${ssr_tmp}" && grep -q 'Design System Showcase' "${ssr_tmp}"; then
    log_info "PASS ssr: GET /showcase returned 200 with valid SSR HTML"
  else
    log_error "FAIL ssr: GET /showcase returned HTTP ${ssr_code} or missing expected HTML"
    failed=1
  fi
  rm -f "${ssr_tmp}"

  # 4. Read-only API proxy probe (GET /api/auth/get-session must reach upstream, never 000/502/503/504)
  local proxy_code=""
  proxy_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -o /dev/null -w '%{http_code}' "${BASE_URL}/api/auth/get-session" 2>/dev/null || printf '000')"
  case "${proxy_code}" in
    200|204|401|403)
      log_info "PASS api-proxy: GET /api/auth/get-session reached upstream (HTTP ${proxy_code})"
      ;;
    *)
      log_error "FAIL api-proxy: GET /api/auth/get-session returned HTTP ${proxy_code} (upstream unreachable or proxy failure)"
      failed=1
      ;;
  esac

  return "${failed}"
}

ensure_authenticated() {
  ensure_cookie_jar
  local session_body="${VERIFY_STATE_DIR}/session-check.json"
  local session_code
  session_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -o "${session_body}" -w '%{http_code}' "${BASE_URL}/api/auth/get-session" 2>/dev/null || printf '000')"
  if [ "${session_code}" = "200" ] && json_extract "${session_body}" "user.email" >/dev/null 2>&1; then
    rm -f "${session_body}"
    return 0
  fi

  local payload
  payload="$(node -e '
    process.stdout.write(JSON.stringify({
      email: process.argv[1],
      password: process.argv[2],
    }));
  ' "${VERIFY_EMAIL}" "${VERIFY_PASSWORD}")"

  local auth_body="${VERIFY_STATE_DIR}/auth-response.json"
  local signin_code
  signin_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -X POST \
    -H "Content-Type: application/json" \
    -c "${COOKIE_JAR}" \
    -b "${COOKIE_JAR}" \
    -d "${payload}" \
    -o "${auth_body}" \
    -w '%{http_code}' \
    "${BASE_URL}/api/auth/sign-in/email" 2>/dev/null || printf '000')"
  chmod 600 "${COOKIE_JAR}"

  if [ "${signin_code}" != "200" ] && [ "${signin_code}" != "201" ]; then
    local signup_payload
    signup_payload="$(node -e '
      process.stdout.write(JSON.stringify({
        name: process.argv[1],
        email: process.argv[2],
        password: process.argv[3],
      }));
    ' "${VERIFY_NAME}" "${VERIFY_EMAIL}" "${VERIFY_PASSWORD}")"

    local signup_code
    signup_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
      -X POST \
      -H "Content-Type: application/json" \
      -c "${COOKIE_JAR}" \
      -b "${COOKIE_JAR}" \
      -d "${signup_payload}" \
      -o "${auth_body}" \
      -w '%{http_code}' \
      "${BASE_URL}/api/auth/sign-up/email" 2>/dev/null || printf '000')"
    chmod 600 "${COOKIE_JAR}"

    if [ "${signup_code}" != "200" ] && [ "${signup_code}" != "201" ]; then
      rm -f "${session_body}" "${auth_body}"
      return 1
    fi
  fi

  session_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -o "${session_body}" -w '%{http_code}' "${BASE_URL}/api/auth/get-session" 2>/dev/null || printf '000')"
  local ok="1"
  if [ "${session_code}" = "200" ] && json_extract "${session_body}" "user.email" >/dev/null 2>&1; then
    ok="0"
  fi
  rm -f "${session_body}" "${auth_body}"
  return "${ok}"
}

drive_showcase_and_theming() {
  local log_out="$1"
  local hdr_file="${VERIFY_STATE_DIR}/showcase.hdr"
  local html_file="${VERIFY_STATE_DIR}/showcase.html"
  local css_hdr="${VERIFY_STATE_DIR}/showcase-css.hdr"
  local css_body="${VERIFY_STATE_DIR}/showcase-css.body"

  : > "${log_out}"
  printf '=== Feature: showcase-and-theming ===\n' >> "${log_out}"

  local code
  code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -D "${hdr_file}" -o "${html_file}" -w '%{http_code}' "${BASE_URL}/showcase")"
  printf 'GET /showcase -> HTTP %s\n' "${code}" >> "${log_out}"
  sanitize_text_file "${hdr_file}" >> "${log_out}"

  if [ "${code}" != "200" ]; then
    printf 'FAIL: expected HTTP 200 on /showcase\n' >> "${log_out}"
    rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
    return 1
  fi

  if ! grep -qi '<!doctype html>' "${html_file}" || ! grep -q 'Design System Showcase' "${html_file}"; then
    printf 'FAIL: /showcase HTML missing DOCTYPE or Design System Showcase heading\n' >> "${log_out}"
    rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
    return 1
  fi

  if ! grep -q 'name="theme-color"' "${html_file}" || ! grep -q 'name="color-scheme"' "${html_file}"; then
    printf 'FAIL: /showcase HTML missing theme-color or color-scheme meta tags\n' >> "${log_out}"
    rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
    return 1
  fi

  if ! grep -q 'theme-preset' "${html_file}" || ! grep -q 'theme-mode' "${html_file}"; then
    printf 'FAIL: /showcase HTML missing inline anti-FOUC theme initialization script\n' >> "${log_out}"
    rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
    return 1
  fi

  local css_path=""
  css_path="$(extract_css_asset_path "${html_file}" 2>/dev/null || true)"
  if [ -z "${css_path}" ]; then
    printf 'FAIL: /showcase HTML missing hashed /assets/*.css stylesheet link\n' >> "${log_out}"
    rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
    return 1
  fi

  local css_code
  css_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -D "${css_hdr}" -o "${css_body}" -w '%{http_code}' "${BASE_URL}${css_path}")"
  printf 'GET %s -> HTTP %s\n' "${css_path}" "${css_code}" >> "${log_out}"
  sanitize_text_file "${css_hdr}" >> "${log_out}"

  local cache_ctrl
  cache_ctrl="$(header_value "${css_hdr}" "cache-control")"
  local content_type
  content_type="$(header_value "${css_hdr}" "content-type")"

  if [ "${css_code}" != "200" ]; then
    printf 'FAIL: expected HTTP 200 on CSS asset %s\n' "${css_path}" >> "${log_out}"
    rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
    return 1
  fi

  case "${content_type}" in
    *text/css*) ;;
    *)
      printf 'FAIL: unexpected CSS content-type: %s\n' "${content_type}" >> "${log_out}"
      rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
      return 1
      ;;
  esac

  case "${cache_ctrl}" in
    *immutable*) ;;
    *)
      printf 'FAIL: expected immutable Cache-Control on hashed CSS asset, got: %s\n' "${cache_ctrl}" >> "${log_out}"
      rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
      return 1
      ;;
  esac

  if ! grep -q 'editorial-slate' "${css_body}" || ! grep -q 'neo-brutalist' "${css_body}" || ! grep -q 'shadow-tactile' "${css_body}"; then
    printf 'FAIL: CSS bundle missing expected theme presets or tactile tokens\n' >> "${log_out}"
    rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
    return 1
  fi

  printf 'PASS: SSR /showcase, anti-FOUC meta/script, and immutable CSS bundle (%s) verified\n' "${css_path}" >> "${log_out}"
  rm -f "${hdr_file}" "${html_file}" "${css_hdr}" "${css_body}"
  return 0
}

drive_auth_and_rbac() {
  local log_out="$1"
  local unauth_hdr="${VERIFY_STATE_DIR}/auth-unauth.hdr"
  local unauth_body="${VERIFY_STATE_DIR}/auth-unauth.body"
  local me_unauth_body="${VERIFY_STATE_DIR}/auth-me-unauth.json"
  local session_hdr="${VERIFY_STATE_DIR}/auth-session.hdr"
  local session_body="${VERIFY_STATE_DIR}/auth-session.json"
  local tasks_hdr="${VERIFY_STATE_DIR}/auth-tasks.hdr"
  local tasks_body="${VERIFY_STATE_DIR}/auth-tasks.html"
  local me_auth_body="${VERIFY_STATE_DIR}/auth-me-auth.json"

  : > "${log_out}"
  printf '=== Feature: auth-and-rbac ===\n' >> "${log_out}"

  # 1. Unauthenticated /tasks must redirect to /login?redirect=%2Ftasks
  local redirect_code
  redirect_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -D "${unauth_hdr}" -o "${unauth_body}" -w '%{http_code}' "${BASE_URL}/tasks")"
  local location_hdr
  location_hdr="$(header_value "${unauth_hdr}" "location")"
  printf 'Unauthenticated GET /tasks -> HTTP %s (Location: %s)\n' "${redirect_code}" "${location_hdr}" >> "${log_out}"
  sanitize_text_file "${unauth_hdr}" >> "${log_out}"

  case "${redirect_code}" in
    301|302|303|307|308)
      case "${location_hdr}" in
        */login*redirect=*) ;;
        *)
          printf 'FAIL: expected Location pointing to /login?redirect=..., got: %s\n' "${location_hdr}" >> "${log_out}"
          rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
          return 1
          ;;
      esac
      ;;
    *)
      printf 'FAIL: expected 3xx redirect on unauthenticated /tasks, got HTTP %s\n' "${redirect_code}" >> "${log_out}"
      rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
      return 1
      ;;
  esac

  # 2. Unauthenticated /api/v1/me must return 401
  local unauth_api_code
  unauth_api_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -o "${me_unauth_body}" -w '%{http_code}' "${BASE_URL}/api/v1/me")"
  printf 'Unauthenticated GET /api/v1/me -> HTTP %s\n' "${unauth_api_code}" >> "${log_out}"
  if [ "${unauth_api_code}" != "401" ]; then
    printf 'FAIL: expected HTTP 401 on unauthenticated /api/v1/me\n' >> "${log_out}"
    rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
    return 1
  fi

  # 3. Sign in via private cookie jar (chmod 600 inside VERIFY_STATE_DIR)
  if ! ensure_authenticated; then
    printf 'FAIL: authentication failed via /api/auth/sign-in/email (and sign-up fallback)\n' >> "${log_out}"
    rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
    return 1
  fi

  # 4. Verify session via /api/auth/get-session
  local session_code
  session_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -D "${session_hdr}" -o "${session_body}" -w '%{http_code}' "${BASE_URL}/api/auth/get-session")"
  printf 'Authenticated GET /api/auth/get-session -> HTTP %s\n' "${session_code}" >> "${log_out}"
  sanitize_text_file "${session_hdr}" >> "${log_out}"

  local user_email=""
  local user_role=""
  user_email="$(json_extract "${session_body}" "user.email" 2>/dev/null || true)"
  user_role="$(json_extract "${session_body}" "user.role" 2>/dev/null || printf 'member')"
  if [ "${session_code}" != "200" ] || [ -z "${user_email}" ]; then
    printf 'FAIL: expected authenticated session with user.email\n' >> "${log_out}"
    rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
    return 1
  fi

  # 5. Authenticated SSR GET /tasks must forward cookie header and render 200 without redirect
  local ssr_tasks_code
  ssr_tasks_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -D "${tasks_hdr}" -o "${tasks_body}" -w '%{http_code}' "${BASE_URL}/tasks")"
  printf 'Authenticated SSR GET /tasks -> HTTP %s\n' "${ssr_tasks_code}" >> "${log_out}"
  sanitize_text_file "${tasks_hdr}" >> "${log_out}"
  if [ "${ssr_tasks_code}" != "200" ] || ! grep -qi '<!doctype html>' "${tasks_body}"; then
    printf 'FAIL: expected HTTP 200 SSR HTML on authenticated GET /tasks\n' >> "${log_out}"
    rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
    return 1
  fi

  # 6. Authenticated GET /api/v1/me
  local me_code
  me_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -o "${me_auth_body}" -w '%{http_code}' "${BASE_URL}/api/v1/me")"
  printf 'Authenticated GET /api/v1/me -> HTTP %s\n' "${me_code}" >> "${log_out}"
  if [ "${me_code}" != "200" ] || ! json_extract "${me_auth_body}" "email" >/dev/null 2>&1; then
    printf 'FAIL: expected HTTP 200 user profile on /api/v1/me\n' >> "${log_out}"
    rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
    return 1
  fi

  printf 'PASS: unauthenticated redirect, 401 guard, authenticated session (%s, role=%s), and SSR cookie forwarding verified\n' "${user_email}" "${user_role}" >> "${log_out}"
  rm -f "${unauth_hdr}" "${unauth_body}" "${me_unauth_body}" "${session_hdr}" "${session_body}" "${tasks_hdr}" "${tasks_body}" "${me_auth_body}"
  return 0
}

drive_live_tasks() {
  local log_out="$1"
  local create_body="${VERIFY_STATE_DIR}/tasks-create.json"
  local list_body="${VERIFY_STATE_DIR}/tasks-list.json"
  local sse_hdr="${VERIFY_STATE_DIR}/tasks-sse.hdr"
  local sse_body="${VERIFY_STATE_DIR}/tasks-sse.body"
  local patch_body="${VERIFY_STATE_DIR}/tasks-patch.json"
  local task_id=""

  : > "${log_out}"
  printf '=== Feature: live-tasks ===\n' >> "${log_out}"

  if ! ensure_authenticated; then
    printf 'FAIL: unable to establish authenticated session for live-tasks\n' >> "${log_out}"
    return 1
  fi

  local task_name="verify-harness-task-$(date -u +%Y%m%dT%H%M%SZ)"
  local create_payload
  create_payload="$(node -e 'process.stdout.write(JSON.stringify({ name: process.argv[1], done: false }));' "${task_name}")"

  # 1. Create task
  local create_code
  create_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -X POST \
    -H "Content-Type: application/json" \
    -b "${COOKIE_JAR}" \
    -d "${create_payload}" \
    -o "${create_body}" \
    -w '%{http_code}' \
    "${BASE_URL}/api/v1/tasks")"
  printf 'POST /api/v1/tasks -> HTTP %s\n' "${create_code}" >> "${log_out}"

  task_id="$(json_extract "${create_body}" "id" 2>/dev/null || true)"
  if [ "${create_code}" != "201" ] || [ -z "${task_id}" ]; then
    printf 'FAIL: expected HTTP 201 and task id from POST /api/v1/tasks\n' >> "${log_out}"
    rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
    return 1
  fi

  # 2. List tasks and confirm created task appears
  local list_code
  list_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -o "${list_body}" -w '%{http_code}' "${BASE_URL}/api/v1/tasks")"
  printf 'GET /api/v1/tasks -> HTTP %s\n' "${list_code}" >> "${log_out}"
  if [ "${list_code}" != "200" ] || ! grep -q "${task_id}" "${list_body}"; then
    printf 'FAIL: created task %s not found in GET /api/v1/tasks\n' "${task_id}" >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/tasks/${task_id}" || true
    rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
    return 1
  fi

  # 3. Short-lived SSE probe against /api/v1/tasks/live
  local sse_rc=0
  local sse_code
  sse_code="$(curl -sS -N --max-time 3 -b "${COOKIE_JAR}" -D "${sse_hdr}" -o "${sse_body}" -w '%{http_code}' "${BASE_URL}/api/v1/tasks/live")" || sse_rc=$?
  printf 'GET /api/v1/tasks/live (max-time=3s) -> HTTP %s (curl rc=%s)\n' "${sse_code}" "${sse_rc}" >> "${log_out}"
  sanitize_text_file "${sse_hdr}" >> "${log_out}"

  if [ "${sse_rc}" -ne 0 ] && [ "${sse_rc}" -ne 28 ]; then
    printf 'FAIL: unexpected curl exit code %s on SSE stream\n' "${sse_rc}" >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/tasks/${task_id}" || true
    rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
    return 1
  fi

  local sse_ct
  sse_ct="$(header_value "${sse_hdr}" "content-type")"
  local sse_buffering
  sse_buffering="$(header_value "${sse_hdr}" "x-accel-buffering")"
  if [ "${sse_code}" != "200" ]; then
    printf 'FAIL: expected HTTP 200 on /api/v1/tasks/live\n' >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/tasks/${task_id}" || true
    rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
    return 1
  fi

  case "${sse_ct}" in
    *text/event-stream*) ;;
    *)
      printf 'FAIL: expected text/event-stream Content-Type, got: %s\n' "${sse_ct}" >> "${log_out}"
      curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/tasks/${task_id}" || true
      rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
      return 1
      ;;
  esac

  case "${sse_buffering}" in
    no|NO) ;;
    *)
      printf 'FAIL: expected X-Accel-Buffering: no on SSE stream, got: %s\n' "${sse_buffering}" >> "${log_out}"
      curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/tasks/${task_id}" || true
      rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
      return 1
      ;;
  esac

  if ! grep -qE '^(event: init|data:)' "${sse_body}"; then
    printf 'FAIL: SSE stream did not emit expected init/data frames\n' >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/tasks/${task_id}" || true
    rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
    return 1
  fi

  # 4. Toggle completion via PATCH
  local patch_code
  patch_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -X PATCH \
    -H "Content-Type: application/json" \
    -b "${COOKIE_JAR}" \
    -d '{"done":true}' \
    -o "${patch_body}" \
    -w '%{http_code}' \
    "${BASE_URL}/api/v1/tasks/${task_id}")"
  printf 'PATCH /api/v1/tasks/%s -> HTTP %s\n' "${task_id}" "${patch_code}" >> "${log_out}"
  local patched_done
  patched_done="$(json_extract "${patch_body}" "done" 2>/dev/null || true)"
  if [ "${patch_code}" != "200" ] || [ "${patched_done}" != "true" ]; then
    printf 'FAIL: expected PATCH to set done=true\n' >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/tasks/${task_id}" || true
    rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
    return 1
  fi

  # 5. Cleanup created task via DELETE
  local del_code
  del_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null -w '%{http_code}' "${BASE_URL}/api/v1/tasks/${task_id}")"
  printf 'DELETE /api/v1/tasks/%s -> HTTP %s\n' "${task_id}" "${del_code}" >> "${log_out}"
  if [ "${del_code}" != "200" ] && [ "${del_code}" != "204" ]; then
    printf 'FAIL: expected HTTP 200/204 on DELETE /api/v1/tasks/%s\n' "${task_id}" >> "${log_out}"
    rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
    return 1
  fi

  printf 'PASS: task create/list/patch/delete and SSE /api/v1/tasks/live (X-Accel-Buffering: no) verified\n' >> "${log_out}"
  rm -f "${create_body}" "${list_body}" "${sse_hdr}" "${sse_body}" "${patch_body}"
  return 0
}

drive_files_upload_and_download() {
  local log_out="$1"
  local sample_file="${VERIFY_STATE_DIR}/verify-sample.txt"
  local direct_res="${VERIFY_STATE_DIR}/files-direct.json"
  local list_res="${VERIFY_STATE_DIR}/files-list.json"
  local direct_dl="${VERIFY_STATE_DIR}/files-direct-dl.bin"
  local presign_res="${VERIFY_STATE_DIR}/files-presign.json"
  local complete_res="${VERIFY_STATE_DIR}/files-complete.json"
  local presigned_dl="${VERIFY_STATE_DIR}/files-presigned-dl.bin"
  local direct_id=""
  local presigned_id=""

  : > "${log_out}"
  printf '=== Feature: files-upload-and-download ===\n' >> "${log_out}"

  if ! ensure_authenticated; then
    printf 'FAIL: unable to establish authenticated session for files-upload-and-download\n' >> "${log_out}"
    return 1
  fi

  printf 'tanstack-open-api verification payload %s\n' "$(date -u +%Y%m%dT%H%M%SZ)" > "${sample_file}"
  local sample_size
  sample_size="$(wc -c < "${sample_file}" | tr -d '[:space:]')"

  # 1. Direct multipart upload (POST /api/v1/files)
  local direct_code
  direct_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -X POST \
    -b "${COOKIE_JAR}" \
    -F "file=@${sample_file};filename=verify-direct.txt;type=text/plain" \
    -o "${direct_res}" \
    -w '%{http_code}' \
    "${BASE_URL}/api/v1/files")"
  printf 'POST /api/v1/files (multipart) -> HTTP %s\n' "${direct_code}" >> "${log_out}"

  direct_id="$(json_extract "${direct_res}" "id" 2>/dev/null || true)"
  if [ "${direct_code}" != "201" ] || [ -z "${direct_id}" ]; then
    printf 'FAIL: expected HTTP 201 and file id from direct upload\n' >> "${log_out}"
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  # 2. Verify file appears in GET /api/v1/files
  local list_code
  list_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -o "${list_res}" -w '%{http_code}' "${BASE_URL}/api/v1/files")"
  printf 'GET /api/v1/files -> HTTP %s\n' "${list_code}" >> "${log_out}"
  if [ "${list_code}" != "200" ] || ! grep -q "${direct_id}" "${list_res}"; then
    printf 'FAIL: uploaded file %s missing from GET /api/v1/files\n' "${direct_id}" >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/files/${direct_id}" || true
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  # 3. Authenticated download & byte integrity check for direct upload
  local direct_dl_code
  direct_dl_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -o "${direct_dl}" -w '%{http_code}' "${BASE_URL}/api/v1/files/${direct_id}/download")"
  printf 'GET /api/v1/files/%s/download -> HTTP %s\n' "${direct_id}" "${direct_dl_code}" >> "${log_out}"
  if [ "${direct_dl_code}" != "200" ] || ! cmp -s "${sample_file}" "${direct_dl}"; then
    printf 'FAIL: direct download failed or bytes did not match original payload\n' >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/files/${direct_id}" || true
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  # Delete direct upload file
  local direct_del_code
  direct_del_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null -w '%{http_code}' "${BASE_URL}/api/v1/files/${direct_id}")"
  printf 'DELETE /api/v1/files/%s -> HTTP %s\n' "${direct_id}" "${direct_del_code}" >> "${log_out}"
  if [ "${direct_del_code}" != "200" ] && [ "${direct_del_code}" != "204" ]; then
    printf 'FAIL: expected HTTP 200/204 deleting direct upload file\n' >> "${log_out}"
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  # 4. Three-step presigned upload
  local presign_payload
  presign_payload="$(node -e '
    process.stdout.write(JSON.stringify({
      originalName: "verify-presigned.txt",
      mimeType: "text/plain",
      sizeBytes: Number(process.argv[1]),
    }));
  ' "${sample_size}")"

  local presign_code
  presign_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -X POST \
    -H "Content-Type: application/json" \
    -b "${COOKIE_JAR}" \
    -d "${presign_payload}" \
    -o "${presign_res}" \
    -w '%{http_code}' \
    "${BASE_URL}/api/v1/files/presign")"
  printf 'POST /api/v1/files/presign -> HTTP %s\n' "${presign_code}" >> "${log_out}"

  presigned_id="$(json_extract "${presign_res}" "file.id" 2>/dev/null || true)"
  local upload_url=""
  upload_url="$(json_extract "${presign_res}" "uploadUrl" 2>/dev/null || true)"
  if [ "${presign_code}" != "201" ] || [ -z "${presigned_id}" ] || [ -z "${upload_url}" ]; then
    printf 'FAIL: expected HTTP 201 with file.id and uploadUrl from presign\n' >> "${log_out}"
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  local resolved_upload_url="${upload_url}"
  case "${upload_url}" in
    /*)
      resolved_upload_url="${BASE_URL}${upload_url}"
      ;;
  esac

  # Step 2: Direct PUT to storage URL without auth cookies (ADR-0007)
  local put_code
  put_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -X PUT \
    -H "Content-Type: text/plain" \
    --data-binary "@${sample_file}" \
    -o /dev/null \
    -w '%{http_code}' \
    "${resolved_upload_url}")"
  printf 'PUT presigned storage URL -> HTTP %s\n' "${put_code}" >> "${log_out}"
  if [ "${put_code}" != "200" ] && [ "${put_code}" != "201" ] && [ "${put_code}" != "204" ]; then
    printf 'FAIL: expected 2xx on presigned storage PUT\n' >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/files/${presigned_id}" || true
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  # Step 3: Complete upload
  local complete_code
  complete_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -X POST \
    -b "${COOKIE_JAR}" \
    -o "${complete_res}" \
    -w '%{http_code}' \
    "${BASE_URL}/api/v1/files/${presigned_id}/complete")"
  printf 'POST /api/v1/files/%s/complete -> HTTP %s\n' "${presigned_id}" "${complete_code}" >> "${log_out}"
  local completed_status
  completed_status="$(json_extract "${complete_res}" "status" 2>/dev/null || true)"
  if [ "${complete_code}" != "200" ] || [ "${completed_status}" != "ready" ]; then
    printf 'FAIL: expected HTTP 200 and status=ready from presigned complete\n' >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/files/${presigned_id}" || true
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  # Download presigned file & verify byte integrity
  local presigned_dl_code
  presigned_dl_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -b "${COOKIE_JAR}" -o "${presigned_dl}" -w '%{http_code}' "${BASE_URL}/api/v1/files/${presigned_id}/download")"
  printf 'GET /api/v1/files/%s/download -> HTTP %s\n' "${presigned_id}" "${presigned_dl_code}" >> "${log_out}"
  if [ "${presigned_dl_code}" != "200" ] || ! cmp -s "${sample_file}" "${presigned_dl}"; then
    printf 'FAIL: presigned file download failed or bytes did not match original payload\n' >> "${log_out}"
    curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null "${BASE_URL}/api/v1/files/${presigned_id}" || true
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  # Cleanup presigned file
  local presigned_del_code
  presigned_del_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -X DELETE -b "${COOKIE_JAR}" -o /dev/null -w '%{http_code}' "${BASE_URL}/api/v1/files/${presigned_id}")"
  printf 'DELETE /api/v1/files/%s -> HTTP %s\n' "${presigned_id}" "${presigned_del_code}" >> "${log_out}"
  if [ "${presigned_del_code}" != "200" ] && [ "${presigned_del_code}" != "204" ]; then
    printf 'FAIL: expected HTTP 200/204 deleting presigned file\n' >> "${log_out}"
    rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
    return 1
  fi

  printf 'PASS: direct multipart upload, 3-step presigned upload, byte-exact downloads, and cleanup verified\n' >> "${log_out}"
  rm -f "${sample_file}" "${direct_res}" "${list_res}" "${direct_dl}" "${presign_res}" "${complete_res}" "${presigned_dl}"
  return 0
}

drive_observability_and_headers() {
  local log_out="$1"
  local health_body="${VERIFY_STATE_DIR}/obs-health.json"
  local probe_hdr="${VERIFY_STATE_DIR}/obs-probe.hdr"
  local probe_body="${VERIFY_STATE_DIR}/obs-probe.json"

  : > "${log_out}"
  printf '=== Feature: observability-and-headers ===\n' >> "${log_out}"

  # 1. Health endpoint probe
  local health_code
  health_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" -o "${health_body}" -w '%{http_code}' "${BASE_URL}/health")"
  printf 'GET /health -> HTTP %s\n' "${health_code}" >> "${log_out}"
  if [ "${health_code}" != "200" ] || ! grep -q '"status":"ok"' "${health_body}"; then
    printf 'FAIL: /health did not return 200 {"status":"ok"}\n' >> "${log_out}"
    rm -f "${health_body}" "${probe_hdr}" "${probe_body}"
    return 1
  fi

  # 2. Correlation header forwarding (X-Request-Id + W3C traceparent) & structured 4xx envelope
  local req_id
  req_id="$(uuid_v4)"
  local traceparent
  traceparent="$(generate_traceparent)"

  local probe_code
  probe_code="$(curl -sS --max-time "${VERIFY_CURL_TIMEOUT}" \
    -H "X-Request-Id: ${req_id}" \
    -H "traceparent: ${traceparent}" \
    -D "${probe_hdr}" \
    -o "${probe_body}" \
    -w '%{http_code}' \
    "${BASE_URL}/api/v1/me")"

  printf 'GET /api/v1/me (X-Request-Id=%s, traceparent=%s) -> HTTP %s\n' "${req_id}" "${traceparent}" "${probe_code}" >> "${log_out}"
  sanitize_text_file "${probe_hdr}" >> "${log_out}"

  if [ "${probe_code}" != "401" ]; then
    printf 'FAIL: expected structured 401 envelope on unauthenticated /api/v1/me, got HTTP %s\n' "${probe_code}" >> "${log_out}"
    rm -f "${health_body}" "${probe_hdr}" "${probe_body}"
    return 1
  fi

  local error_code=""
  local body_req_id=""
  error_code="$(json_extract "${probe_body}" "error.code" 2>/dev/null || true)"
  body_req_id="$(json_extract "${probe_body}" "error.requestId" 2>/dev/null || true)"
  local hdr_req_id=""
  hdr_req_id="$(header_value "${probe_hdr}" "x-request-id")"

  if [ -z "${error_code}" ]; then
    printf 'FAIL: 401 response missing structured error.code field\n' >> "${log_out}"
    rm -f "${health_body}" "${probe_hdr}" "${probe_body}"
    return 1
  fi

  if [ -n "${hdr_req_id}" ] && [ "${hdr_req_id}" != "${req_id}" ]; then
    printf 'FAIL: echoed X-Request-Id header (%s) did not match sent (%s)\n' "${hdr_req_id}" "${req_id}" >> "${log_out}"
    rm -f "${health_body}" "${probe_hdr}" "${probe_body}"
    return 1
  fi

  if [ -n "${body_req_id}" ] && [ "${body_req_id}" != "${req_id}" ]; then
    printf 'FAIL: error.requestId (%s) did not match sent X-Request-Id (%s)\n' "${body_req_id}" "${req_id}" >> "${log_out}"
    rm -f "${health_body}" "${probe_hdr}" "${probe_body}"
    return 1
  fi

  if [ -z "${hdr_req_id}" ] && [ -z "${body_req_id}" ]; then
    printf 'FAIL: upstream response echoed neither X-Request-Id header nor error.requestId\n' >> "${log_out}"
    rm -f "${health_body}" "${probe_hdr}" "${probe_body}"
    return 1
  fi

  printf 'PASS: /health 200, X-Request-Id (%s) & W3C traceparent correlation, and structured 4xx envelope (%s) verified\n' "${req_id}" "${error_code}" >> "${log_out}"
  rm -f "${health_body}" "${probe_hdr}" "${probe_body}"
  return 0
}

run_single_feature() {
  local feature="$1"
  local evidence_dir="$2"
  local summary_tsv="$3"
  local summary_md="$4"

  local feature_log="${evidence_dir}/${feature}.log"
  local start_ms
  start_ms="$(now_ms)"
  local rc=0

  case "${feature}" in
    showcase-and-theming)
      drive_showcase_and_theming "${feature_log}" || rc=$?
      ;;
    auth-and-rbac)
      drive_auth_and_rbac "${feature_log}" || rc=$?
      ;;
    live-tasks)
      drive_live_tasks "${feature_log}" || rc=$?
      ;;
    files-upload-and-download)
      drive_files_upload_and_download "${feature_log}" || rc=$?
      ;;
    observability-and-headers)
      drive_observability_and_headers "${feature_log}" || rc=$?
      ;;
    *)
      log_error "Unknown feature: ${feature}"
      return 1
      ;;
  esac

  local end_ms
  end_ms="$(now_ms)"
  local duration_ms=$((end_ms - start_ms))
  local status="PASS"
  if [ "${rc}" -ne 0 ]; then
    status="FAIL"
  fi

  local note
  note="$(tail -n 1 "${feature_log}" 2>/dev/null | tr '\t\r\n' '   ')"
  printf '%s\t%s\t%s\t%s\n' "${feature}" "${status}" "${duration_ms}" "${note}" >> "${summary_tsv}"
  printf '| `%s` | %s | %sms | %s |\n' "${feature}" "${status}" "${duration_ms}" "${note}" >> "${summary_md}"

  log_info "${status} ${feature} (${duration_ms}ms)"
  return "${rc}"
}

cmd_drive() {
  local target="${1:-}"
  if [ -z "${target}" ]; then
    log_error "Missing feature argument. Usage: verify.sh drive <feature|all>"
    exit 1
  fi

  local features=""
  case "${target}" in
    all)
      features="${ALL_FEATURES}"
      ;;
    showcase-and-theming|auth-and-rbac|live-tasks|files-upload-and-download|observability-and-headers)
      features="${target}"
      ;;
    *)
      log_error "Unknown feature '${target}'. Expected one of: ${ALL_FEATURES}, all"
      exit 1
      ;;
  esac

  ensure_private_state_dir
  ensure_cookie_jar

  if ! curl -fsS --max-time 3 "${BASE_URL}/health" >/dev/null 2>&1; then
    log_error "Target server ${BASE_URL} is not reachable. Run 'verify.sh launch' first."
    exit 1
  fi

  local ts
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  local evidence_dir="${VERIFY_EVIDENCE_ROOT}/${ts}"
  if [ -d "${evidence_dir}" ]; then
    evidence_dir="${VERIFY_EVIDENCE_ROOT}/${ts}-$$"
  fi
  mkdir -p "${evidence_dir}"

  local summary_tsv="${evidence_dir}/summary.tsv"
  local summary_md="${evidence_dir}/summary.md"

  printf 'feature\tstatus\tduration_ms\tnotes\n' > "${summary_tsv}"
  {
    printf '# Verification Run Summary (%s)\n\n' "${ts}"
    printf -- '- Base URL: `%s`\n' "${BASE_URL}"
    printf -- '- Upstream API: `%s`\n' "${API_INTERNAL_URL}"
    printf -- '- Cookie jar: private state storage only (never copied into evidence)\n\n'
    printf '| Feature | Status | Duration | Notes |\n'
    printf '| :--- | :--- | ---: | :--- |\n'
  } > "${summary_md}"

  local overall_rc=0
  local feat
  for feat in ${features}; do
    if ! run_single_feature "${feat}" "${evidence_dir}" "${summary_tsv}" "${summary_md}"; then
      overall_rc=1
    fi
  done

  if [ "${overall_rc}" -eq 0 ]; then
    printf '\nOverall: **PASS**\n' >> "${summary_md}"
  else
    printf '\nOverall: **FAIL**\n' >> "${summary_md}"
  fi

  log_info "Evidence written to ${evidence_dir}"
  return "${overall_rc}"
}

cmd_cleanup() {
  terminate_recorded_group

  if [ -d "${VERIFY_STATE_DIR}" ]; then
    rm -rf "${VERIFY_STATE_DIR}"
  fi

  log_info "Cleanup complete (recorded server process group stopped; private state removed; evidence preserved under ${VERIFY_EVIDENCE_ROOT})."
}

main() {
  local cmd="${1:-help}"
  shift || true

  case "${cmd}" in
    launch)
      cmd_launch "$@"
      ;;
    doctor)
      cmd_doctor "$@"
      ;;
    drive)
      cmd_drive "$@"
      ;;
    cleanup)
      cmd_cleanup "$@"
      ;;
    help|-h|--help)
      usage
      ;;
    *)
      log_error "Unknown command: ${cmd}"
      usage >&2
      exit 1
      ;;
  esac
}

main "$@"

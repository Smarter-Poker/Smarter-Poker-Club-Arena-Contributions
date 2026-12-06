#!/usr/bin/env bash
# Shared bounded GitHub API retry helper (Wave J).
#
# Usage:
#   bash scripts/release/gh-retry.sh [--idempotent] -- gh api ...
#
# Retries transient transport/gateway/rate-limit failures (HTTP 502/503/504/429,
# connection reset, TLS handshake timeout, Bad Gateway, Service Unavailable,
# Gateway Timeout) up to GH_RETRY_MAX_ATTEMPTS (default 4) with exponential
# backoff + jitter (GH_RETRY_BASE_SLEEP_SEC, default 2).
#
# Hard fail-closed rules:
#   - NEVER retries HTTP 400/401/403/404/422 validation/auth/permission errors.
#   - NEVER retries non-GET mutations (-X/--method POST/PUT/PATCH/DELETE,
#     -f/-F/--field/--raw-field/--input, or mutating gh subcommands) unless
#     --idempotent is explicitly passed.
#   - Buffers stdout per attempt so callers never receive concatenated output
#     from failed attempts; emits exact stdout/stderr and exit code of the
#     winning or final attempt.
set -Eeuo pipefail

usage() {
  echo "Usage: $0 [--idempotent] [--max-attempts N] [--base-sleep SEC] -- gh <args...>" >&2
  exit 64
}

idempotent=0
max_attempts="${GH_RETRY_MAX_ATTEMPTS:-4}"
base_sleep="${GH_RETRY_BASE_SLEEP_SEC:-2}"
max_jitter="${GH_RETRY_MAX_JITTER_SEC:-1}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --idempotent)
      idempotent=1
      shift
      ;;
    --max-attempts)
      [ "$#" -ge 2 ] || usage
      max_attempts="$2"
      shift 2
      ;;
    --base-sleep)
      [ "$#" -ge 2 ] || usage
      base_sleep="$2"
      shift 2
      ;;
    --help|-h)
      usage
      ;;
    --)
      shift
      break
      ;;
    -*)
      echo "gh-retry: unknown option: $1" >&2
      usage
      ;;
    *)
      break
      ;;
  esac
done

[ "$#" -gt 0 ] || usage

[[ "$max_attempts" =~ ^[1-9][0-9]*$ ]] || {
  echo "gh-retry: invalid GH_RETRY_MAX_ATTEMPTS: $max_attempts" >&2
  exit 64
}
[[ "$base_sleep" =~ ^[0-9]+([.][0-9]+)?$ ]] || {
  echo "gh-retry: invalid GH_RETRY_BASE_SLEEP_SEC: $base_sleep" >&2
  exit 64
}
[[ "$max_jitter" =~ ^[0-9]+([.][0-9]+)?$ ]] || {
  echo "gh-retry: invalid GH_RETRY_MAX_JITTER_SEC: $max_jitter" >&2
  exit 64
}

# Detect whether the wrapped command performs a non-GET mutation.
is_mutating_command() {
  local -a args=("$@")
  local i=0 n=${#args[@]} arg next method='' sub1='' sub2=''
  # Skip leading binary (e.g. gh or /path/to/gh) when collecting subcommands.
  if [ "$n" -gt 1 ]; then
    sub1="${args[1]}"
  fi
  if [ "$n" -gt 2 ]; then
    sub2="${args[2]}"
  fi

  # Check gh api mutation flags regardless of position.
  for (( i = 1; i < n; i++ )); do
    arg="${args[$i]}"
    case "$arg" in
      -X|--method)
        if [ $((i + 1)) -lt "$n" ]; then
          next="${args[$((i + 1))]}"
          method=$(printf '%s' "$next" | tr '[:lower:]' '[:upper:]')
          case "$method" in
            GET|HEAD) ;;
            *) return 0 ;;
          esac
          i=$((i + 1))
        else
          return 0
        fi
        ;;
      --method=*)
        method=$(printf '%s' "${arg#--method=}" | tr '[:lower:]' '[:upper:]')
        case "$method" in
          GET|HEAD) ;;
          *) return 0 ;;
        esac
        ;;
      -X?*)
        method=$(printf '%s' "${arg#-X}" | tr '[:lower:]' '[:upper:]')
        case "$method" in
          GET|HEAD) ;;
          *) return 0 ;;
        esac
        ;;
      -f|-F|--field|--raw-field|--input|-f?*|-F?*|--field=*|--raw-field=*|--input=*)
        return 0
        ;;
    esac
  done

  # Non-`api` mutating gh subcommands.
  case "$sub1:$sub2" in
    pr:create|pr:merge|pr:close|pr:reopen|pr:edit|pr:comment|pr:review|pr:ready|\
    issue:create|issue:close|issue:reopen|issue:edit|issue:comment|issue:delete|\
    release:create|release:edit|release:delete|release:upload|\
    workflow:run|workflow:enable|workflow:disable|\
    run:rerun|run:cancel|run:delete|\
    variable:set|variable:delete|\
    secret:set|secret:delete|\
    label:create|label:edit|label:delete|\
    repo:create|repo:delete|repo:edit|repo:archive|repo:rename)
      return 0
      ;;
  esac

  return 1
}

# Hard non-retryable HTTP 4xx auth/validation errors (never retry).
is_non_retryable_error() {
  local text="$1"
  if printf '%s' "$text" | grep -qiE \
    'HTTP[[:space:]]+(400|401|403|404|422)\b|"status"[[:space:]]*:[[:space:]]*"?(400|401|403|404|422)"?\b|\b(Bad Request|Unauthorized|Forbidden|Not Found|Unprocessable Entity|Validation Failed)\b'; then
    return 0
  fi
  return 1
}

# Transient network, gateway, or rate-limit errors eligible for bounded retry.
is_transient_error() {
  local text="$1"
  if printf '%s' "$text" | grep -qiE \
    'HTTP[[:space:]]+(502|503|504|429)\b|"status"[[:space:]]*:[[:space:]]*"?(502|503|504|429)"?\b|\b(Bad Gateway|Service Unavailable|Gateway Time-?out|Too Many Requests)\b|connection[[:space:]]+(reset|refused|timed out)|broken pipe|unexpected EOF|TLS handshake|i/o timeout|context deadline exceeded|timed out|temporary failure in name resolution|no such host|network is unreachable|stream error:.*INTERNAL_ERROR|GOAWAY'; then
    return 0
  fi
  return 1
}

compute_backoff_sec() {
  local attempt="$1"
  awk -v base="$base_sleep" -v attempt="$attempt" -v max_j="$max_jitter" -v seed="$((RANDOM + $$ + attempt * 997))" '
    BEGIN {
      srand(seed);
      exp_s = base * (2 ^ (attempt - 1));
      jit = (base > 0 && max_j > 0) ? (rand() * max_j) : 0;
      printf "%.3f\n", exp_s + jit;
    }
  '
}

mutating=0
if is_mutating_command "$@"; then
  mutating=1
fi

effective_max_attempts="$max_attempts"
if [ "$mutating" -eq 1 ] && [ "$idempotent" -eq 0 ]; then
  effective_max_attempts=1
fi

tmp_root="${TMPDIR:-/tmp}"
mkdir -p "$tmp_root" 2>/dev/null || true
out_file=$(mktemp "${tmp_root%/}/gh-retry.out.XXXXXX")
err_file=$(mktemp "${tmp_root%/}/gh-retry.err.XXXXXX")
cleanup() {
  rm -f -- "$out_file" "$err_file"
}
trap cleanup EXIT

attempt=1
rc=0
while [ "$attempt" -le "$effective_max_attempts" ]; do
  : > "$out_file"
  : > "$err_file"
  rc=0
  "$@" >"$out_file" 2>"$err_file" || rc=$?
  if [ "$rc" -eq 0 ]; then
    cat "$out_file"
    cat "$err_file" >&2
    exit 0
  fi

  combined="$(cat "$err_file" "$out_file")"
  if is_non_retryable_error "$combined"; then
    cat "$out_file"
    cat "$err_file" >&2
    exit "$rc"
  fi

  if [ "$attempt" -ge "$effective_max_attempts" ] || ! is_transient_error "$combined"; then
    cat "$out_file"
    cat "$err_file" >&2
    exit "$rc"
  fi

  sleep_sec=$(compute_backoff_sec "$attempt")
  echo "gh-retry: transient failure on attempt ${attempt}/${effective_max_attempts} (rc=${rc}); retrying in ${sleep_sec}s" >&2
  if awk -v s="$sleep_sec" 'BEGIN { exit !(s > 0) }'; then
    sleep "$sleep_sec"
  fi
  attempt=$((attempt + 1))
done

cat "$out_file"
cat "$err_file" >&2
exit "${rc:-1}"

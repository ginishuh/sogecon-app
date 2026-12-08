#!/usr/bin/env bash
set -euo pipefail

# Deploy alumni api/web containers on a VPS.
# - 기본 모드: VPS에서 로컬 이미지를 빌드한 뒤 배포
# - 선택 모드: --pull-images 지정 시 외부 레지스트리 이미지를 pull하여 배포
#
# Usage:
#   bash scripts/deploy-vps.sh -t <tag> [--prefix local/sogecon] [--local-build|--pull-images] \
#       [--env .env.api] [--web-env .env.web] \
#       [--web-api-base https://api.example.com] \  # omit on openclaw prod; .env.web is authority
#       [--skip-migrate] [--seed-admin] [--uploads /var/lib/sogecon/uploads] \
#       [--network sogecon_net] [--api-health URL] [--web-health URL]

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

IMAGE_PREFIX_DEFAULT="local/sogecon"
TAG=""
IMAGE_PREFIX="${IMAGE_PREFIX_DEFAULT}"
ENV_FILE=".env.api"
WEB_ENV_FILE=".env.web"
UPLOADS_DIR="/var/lib/sogecon/uploads"
NET_NAME="sogecon_net"
DO_MIGRATE=1
DO_SEED_ADMIN=0
API_HEALTH=""
WEB_HEALTH=""
WEB_API_BASE=""
WEB_API_BASE_OVERRIDE=0
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-60}
PULL_IMAGES=0

# Keep this list in lockstep with ops/cloud-build.sh. These values are public
# build configuration, but .env.web is parsed as data: it is never sourced or
# evaluated by this deploy wrapper.
WEB_BUILD_PUBLIC_KEYS=(
  NEXT_PUBLIC_WEB_API_BASE
  NEXT_PUBLIC_SITE_URL
  NEXT_PUBLIC_VAPID_PUBLIC_KEY
  NEXT_PUBLIC_ANALYTICS_ID
  NEXT_PUBLIC_ENABLE_SW
  NEXT_PUBLIC_RELAX_CSP
  NEXT_PUBLIC_IMAGE_DOMAINS
  NEXT_PUBLIC_SENTRY_DSN
)
declare -A WEB_BUILD_PUBLIC_ENV=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    -t|--tag)
      TAG="$2"; shift 2;;
    -p|--prefix)
      IMAGE_PREFIX="$2"; shift 2;;
    --pull-images)
      PULL_IMAGES=1; shift 1;;
    --local-build)
      PULL_IMAGES=0; shift 1;;
    -e|--env)
      ENV_FILE="$2"; shift 2;;
    -w|--web-env)
      WEB_ENV_FILE="$2"; shift 2;;
    --web-api-base)
      WEB_API_BASE="$2"; WEB_API_BASE_OVERRIDE=1; shift 2;;
    --uploads)
      UPLOADS_DIR="$2"; shift 2;;
    --network)
      NET_NAME="$2"; shift 2;;
    --skip-migrate)
      DO_MIGRATE=0; shift 1;;
    --seed-admin)
      DO_SEED_ADMIN=1; shift 1;;
    --api-health)
      API_HEALTH="$2"; shift 2;;
    --web-health)
      WEB_HEALTH="$2"; shift 2;;
    -h|--help)
      sed -n '1,40p' "$0"; exit 0;;
    *)
      echo "Unknown arg: $1" >&2; exit 1;;
  esac
done

if [[ ! "${HEALTH_TIMEOUT}" =~ ^[0-9]+$ || "${HEALTH_TIMEOUT}" =~ ^0+$ ]]; then
  echo "HEALTH_TIMEOUT must be a positive integer number of seconds." >&2
  exit 1
fi

extract_web_build_env() {
  local line key value
  [[ -f "$WEB_ENV_FILE" ]] || return 0

  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$ ]]; then
      key=${BASH_REMATCH[2]}
      case "$key" in
        NEXT_PUBLIC_WEB_API_BASE|NEXT_PUBLIC_SITE_URL|NEXT_PUBLIC_VAPID_PUBLIC_KEY|NEXT_PUBLIC_ANALYTICS_ID|NEXT_PUBLIC_ENABLE_SW|NEXT_PUBLIC_RELAX_CSP|NEXT_PUBLIC_IMAGE_DOMAINS|NEXT_PUBLIC_SENTRY_DSN) ;;
        *) continue ;;
      esac
      value=${BASH_REMATCH[3]}
      value="${value#"${value%%[![:space:]]*}"}"
      value="${value%"${value##*[![:space:]]}"}"
      case "${value}" in
        \"*\") value=${value:1:${#value}-2} ;;
        \'*\') value=${value:1:${#value}-2} ;;
      esac
      WEB_BUILD_PUBLIC_ENV["$key"]="$value"
    fi
  done <"$WEB_ENV_FILE"

  if [[ "$WEB_API_BASE_OVERRIDE" -eq 0 ]]; then
    WEB_API_BASE=${WEB_BUILD_PUBLIC_ENV[NEXT_PUBLIC_WEB_API_BASE]:-}
  fi
}

# Web 소스맵 업로드는 빌드 호스트에 로그인된 sentry CLI 토큰을 쓴다(wastelite-suite와 같은 방식).
# 로그인 토큰은 만료가 짧아 빌드마다 갱신한 값을 메모리로만 받고 파일·로그에 남기지 않는다.
# 비로그인 SSH 셸에서는 ~/.local/bin 이 PATH에 없을 수 있어 기본 사용자 경로도 함께 확인한다.
sentry_cli_bin() {
  if command -v sentry >/dev/null 2>&1; then
    command -v sentry
    return 0
  fi
  if [[ -n "${HOME:-}" && -x "${HOME}/.local/bin/sentry" ]]; then
    printf '%s\n' "${HOME}/.local/bin/sentry"
    return 0
  fi
  return 1
}

sentry_cli_auth_token() {
  local sentry_bin
  sentry_bin=$(sentry_cli_bin) || return 0
  "$sentry_bin" auth refresh >/dev/null 2>&1 || true
  "$sentry_bin" auth token 2>/dev/null || true
}

if [[ -z "$TAG" ]]; then
  echo "-t|--tag <tag> is required (e.g., a commit SHA)" >&2
  exit 1
fi

API_IMAGE="${IMAGE_PREFIX}/alumni-api:${TAG}"
WEB_IMAGE="${IMAGE_PREFIX}/alumni-web:${TAG}"

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required on the VPS" >&2
  exit 1
fi

echo "[deploy] Using images:" "$API_IMAGE" "|" "$WEB_IMAGE"

if [[ "$PULL_IMAGES" -eq 1 ]]; then
  echo "[deploy] Pull images from registry"
  docker pull "$API_IMAGE"
  docker pull "$WEB_IMAGE"
else
  echo "[deploy] Build images on VPS (no registry)"
  extract_web_build_env
  if [[ -z "$WEB_API_BASE" ]]; then
    echo "NEXT_PUBLIC_WEB_API_BASE is required for local Web image build; set it in ${WEB_ENV_FILE} or pass --web-api-base <https-url>." >&2
    exit 1
  fi
  WEB_BUILD_ENV=(
    "IMAGE_TAG=$TAG"
    "SENTRY_RELEASE=$TAG"
    "IMAGE_PREFIX=$IMAGE_PREFIX"
    "PUSH_IMAGES=0"
    "NEXT_PUBLIC_WEB_API_BASE=$WEB_API_BASE"
  )
  for key in "${WEB_BUILD_PUBLIC_KEYS[@]}"; do
    [[ "$key" == NEXT_PUBLIC_WEB_API_BASE ]] && continue
    value=${WEB_BUILD_PUBLIC_ENV[$key]:-}
    [[ -n "$value" ]] && WEB_BUILD_ENV+=("$key=$value")
  done

  # The supplied .env.web (plus the explicit API-base option) is authoritative
  # for these build-time values. Remove every allowlisted key before invoking
  # cloud-build so stale values from the parent shell cannot become build args.
  for key in "${WEB_BUILD_PUBLIC_KEYS[@]}"; do
    unset "$key"
  done
  unset SENTRY_AUTH_TOKEN
  sentry_auth_token=$(sentry_cli_auth_token)
  if [[ -z "$sentry_auth_token" ]]; then
    echo "[deploy] sentry CLI is not logged in; Web source maps will not be uploaded"
  fi
  # 토큰은 env 인자로 넘기지 않고 subshell export로만 전달해 프로세스 목록에 남기지 않는다.
  (
    if [[ -n "$sentry_auth_token" ]]; then
      export SENTRY_AUTH_TOKEN="$sentry_auth_token"
    fi
    env "${WEB_BUILD_ENV[@]}" bash "$ROOT_DIR/ops/cloud-build.sh"
  )
  unset sentry_auth_token
fi

if [[ -n "$NET_NAME" ]]; then
  echo "[deploy] Ensure network: $NET_NAME"
  docker network inspect "$NET_NAME" >/dev/null 2>&1 || docker network create "$NET_NAME"
fi

if [[ "$DO_MIGRATE" -eq 1 ]]; then
  echo "[deploy] Run DB migration"
  ENV_FILE="$ENV_FILE" API_IMAGE="$API_IMAGE" DOCKER_NETWORK="$NET_NAME" bash "$ROOT_DIR/ops/cloud-migrate.sh"
fi

if [[ "$DO_SEED_ADMIN" -eq 1 ]]; then
  echo "[deploy] Run admin bootstrap seed"
  ENV_FILE="$ENV_FILE" API_IMAGE="$API_IMAGE" DOCKER_NETWORK="$NET_NAME" bash "$ROOT_DIR/ops/cloud-seed-admin.sh"
fi

echo "[deploy] Restart containers"
API_IMAGE="$API_IMAGE" WEB_IMAGE="$WEB_IMAGE" \
  API_ENV_FILE="$ENV_FILE" WEB_ENV_FILE="$WEB_ENV_FILE" \
  RELEASE="$TAG" \
  DOCKER_NETWORK="$NET_NAME" \
  UPLOADS_DIR="$UPLOADS_DIR" \
  bash "$ROOT_DIR/ops/cloud-start.sh"

health() {
  local url="$1"; local name="$2"
  if [[ -z "$url" ]]; then return 0; fi
  echo "[health] $name → $url"
  for i in $(seq 1 "$HEALTH_TIMEOUT"); do
    code=$(curl -fsS -o /dev/null -w "%{http_code}" "$url" || true)
    if [[ "$code" == "200" ]]; then
      echo "[health] $name OK(200)"; return 0
    fi
    sleep 1
  done
  echo "[health] $name failed; last code=$code" >&2
  return 1
}

set +e
RC=0
health "$API_HEALTH" "api" || RC=1
health "$WEB_HEALTH" "web" || RC=1
set -e

if [[ $RC -ne 0 ]]; then
  echo "[deploy] One or more health checks failed. Consider rolling back to a previous tag." >&2
  exit 1
fi

echo "[deploy] Done"

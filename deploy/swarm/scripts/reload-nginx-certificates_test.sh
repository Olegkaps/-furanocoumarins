#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
TEST_ROOT="$(mktemp -d)"
trap 'rm -rf "${TEST_ROOT}"' EXIT
export TEST_ROOT

cat >"${TEST_ROOT}/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"${TEST_ROOT}/calls"

if [[ "$1" == ps ]]; then
  printf '%s' "${TEST_CONTAINERS}"
elif [[ "$*" == 'exec task1 nginx -t' && "${TEST_INVALID_CONFIG}" == true ]]; then
  exit 1
fi
DOCKER
chmod +x "${TEST_ROOT}/docker"
export PATH="${TEST_ROOT}:${PATH}"

run_case() {
  export TEST_CONTAINERS="$1" TEST_INVALID_CONFIG="$2"
  : >"${TEST_ROOT}/calls"
  bash "${ROOT_DIR}/deploy/swarm/scripts/reload-nginx-certificates.sh" "${@:3}"
}

run_case $'task1\ntask2\n' false
cat >"${TEST_ROOT}/expected" <<'EXPECTED'
ps --filter label=com.docker.swarm.service.name=furanocoumarins_nginx --format {{.ID}}
exec task1 nginx -t
exec task1 nginx -s reload
exec task2 nginx -t
exec task2 nginx -s reload
EXPECTED
diff -u "${TEST_ROOT}/expected" "${TEST_ROOT}/calls"

run_case task1 false custom_nginx
grep -Fq 'label=com.docker.swarm.service.name=custom_nginx' "${TEST_ROOT}/calls"

if run_case '' false; then
  echo 'Missing nginx task must fail the hook' >&2
  exit 1
fi
if grep -q '^exec ' "${TEST_ROOT}/calls"; then
  echo 'Missing nginx task unexpectedly executed a command' >&2
  exit 1
fi

if run_case task1 true; then
  echo 'Invalid nginx config must fail the hook' >&2
  exit 1
fi
if grep -q 'nginx -s reload' "${TEST_ROOT}/calls"; then
  echo 'Invalid nginx config was reloaded' >&2
  exit 1
fi

echo 'nginx certificate deploy-hook tests passed'

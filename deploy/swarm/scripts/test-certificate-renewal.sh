#!/usr/bin/env bash
set -euo pipefail

# Isolated local-CA integration test; never contacts Let's Encrypt.
# Requires an already running Docker/Podman engine. Evidence survives cleanup.
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
ENGINE="${CONTAINER_ENGINE:-docker}"
EVIDENCE_ROOT="${TLS_TEST_EVIDENCE:-/tmp}"
NAME="furano-tls-$$"
mkdir -p "${EVIDENCE_ROOT}"
EVIDENCE="$(mktemp -d "${EVIDENCE_ROOT}/furano-tls-renewal.XXXXXX")"
mkdir -p "${EVIDENCE}"/{certificates,webroot,config}
EVIDENCE="$(cd "${EVIDENCE}" && pwd)"

cp "${ROOT}/deploy/swarm/scripts/reload-nginx-certificates.sh" "${EVIDENCE}/reload-hook"
cp "${ROOT}/deploy/swarm/configs/nginx.conf" "${EVIDENCE}/production-nginx.conf"
shasum -a 256 "${EVIDENCE}/reload-hook" "${EVIDENCE}/production-nginx.conf" >"${EVIDENCE}/sources.sha256"

: >"${EVIDENCE}/cycles.log"
: >"${EVIDENCE}/hooks.log"
exec > >(tee "${EVIDENCE}/test.log") 2>&1

cleanup() {
  local result=$?
  trap - EXIT
  for component in cron nginx ca; do
    "${ENGINE}" logs "${NAME}-${component}" >"${EVIDENCE}/${component}.log" 2>&1 || true
    "${ENGINE}" rm -f "${NAME}-${component}" >/dev/null 2>&1 || true
  done
  "${ENGINE}" network rm "${NAME}" >/dev/null 2>&1 || true
  "${ENGINE}" rmi "${NAME}-tools" >/dev/null 2>&1 || true

  "${ENGINE}" ps -a --filter "name=${NAME}" >"${EVIDENCE}/cleanup-containers.log" 2>&1 || true
  "${ENGINE}" network ls --filter "name=${NAME}" >"${EVIDENCE}/cleanup-networks.log" 2>&1 || true
  "${ENGINE}" images "${NAME}-tools" >"${EVIDENCE}/cleanup-images.log" 2>&1 || true

  find "${EVIDENCE}/certificates/renewal" -type f -exec cp {} "${EVIDENCE}/" \; 2>/dev/null || true
  # Disposable CA/account/private keys are not part of the retained evidence.
  rm -rf "${EVIDENCE}/certificates" "${EVIDENCE}/webroot"
  rm -f "${EVIDENCE}/config/ca.key"
  printf '%s exit=%s evidence=%s\n' "$(date -u +%FT%TZ)" "${result}" "${EVIDENCE}"
  exit "${result}"
}
trap cleanup EXIT

stage() { printf '\n%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
stage 'Building disposable Certbot/cron/Docker CLI tools'
cat >"${EVIDENCE}/Dockerfile" <<'EOF'
FROM docker:28-cli
RUN apk add --no-cache certbot bash openssl curl
EOF
"${ENGINE}" build -t "${NAME}-tools" "${EVIDENCE}"
"${ENGINE}" network create "${NAME}"
SOCKET=/var/run/docker.sock
if [[ "${ENGINE}" == podman ]]; then
  SOCKET="$(podman info --format '{{.Host.RemoteSocket.Path}}')"
fi

"${ENGINE}" run -d --name "${NAME}-cron" --network "${NAME}" \
  -v "${SOCKET}:/var/run/docker.sock" \
  -v "${EVIDENCE}:/evidence" \
  -v "${EVIDENCE}/certificates:/etc/letsencrypt" \
  -v "${EVIDENCE}/webroot:/var/www/certbot" \
  -v "${EVIDENCE}/reload-hook:/reload-hook:ro" \
  "${NAME}-tools" sleep 600
run() { "${ENGINE}" exec "${NAME}-cron" "$@"; }
DNS="$(run awk '/^nameserver/ {print $2; exit}' /etc/resolv.conf)"
run openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=pebble \
  -keyout /evidence/config/ca.key -out /evidence/config/ca.pem
cat >"${EVIDENCE}/config/pebble.json" <<'EOF'
{
  "pebble": {
    "listenAddress": "0.0.0.0:14000",
    "managementListenAddress": "0.0.0.0:15000",
    "certificate": "/config/ca.pem",
    "privateKey": "/config/ca.key",
    "httpPort": 80,
    "tlsPort": 443,
    "profiles": {
      "default": {
        "description": "isolated renewal test",
        "validityPeriod": 7776000
      }
    }
  }
}
EOF
"${ENGINE}" run -d --name "${NAME}-ca" --network "${NAME}" --network-alias pebble \
  -e PEBBLE_VA_NOSLEEP=1 -v "${EVIDENCE}/config:/config:ro" \
  ghcr.io/letsencrypt/pebble:latest -config /config/pebble.json -dnsserver "${DNS}:53"

HOSTS=(176.108.251.108.nip.io 176.108.251.108.sslip.io)
cat >"${EVIDENCE}/config/nginx.conf" <<'EOF'
events {}
http {
  server {
    listen 80;
    location ^~ /.well-known/acme-challenge/ {
      root /var/www/certbot;
      try_files $uri =404;
    }
  }
}
EOF
"${ENGINE}" run -d --name "${NAME}-nginx" --network "${NAME}" \
  --network-alias "${HOSTS[0]}" --network-alias "${HOSTS[1]}" \
  --label com.docker.swarm.service.name=furanocoumarins_nginx \
  -v "${EVIDENCE}/config/nginx.conf:/etc/nginx/nginx.conf:ro" \
  -v "${EVIDENCE}/certificates:/etc/letsencrypt:ro" \
  -v "${EVIDENCE}/webroot:/var/www/certbot:ro" nginx:stable-alpine

certbot() { run certbot "$@" --non-interactive --no-verify-ssl --server https://pebble:14000/dir; }
stage 'Issuing two independent real HTTP-01 lineages against local Pebble'
for host in "${HOSTS[@]}"; do
  certbot certonly --webroot -w /var/www/certbot --cert-name "${host}" \
    -d "${host}" --agree-tos --register-unsafely-without-email
  certbot reconfigure --cert-name "${host}" --authenticator webroot \
    --webroot-path /var/www/certbot --installer null
  grep -q '^authenticator = webroot$' "${EVIDENCE}/certificates/renewal/${host}.conf"
  grep -q '^installer = null$' "${EVIDENCE}/certificates/renewal/${host}.conf"
done

stage 'Loading actual production HTTP challenge and TLS server blocks'
printf 'events {}\nhttp {\n' >"${EVIDENCE}/config/nginx.conf"
sed '/include \/etc\/nginx\/monitoring\/nginx-metrics.conf;/d' \
  "${EVIDENCE}/production-nginx.conf" >>"${EVIDENCE}/config/nginx.conf"
printf '\n}\n' >>"${EVIDENCE}/config/nginx.conf"
# Existing production Certbot nginx tuning files are an upgrade prerequisite.
printf 'ssl_protocols TLSv1.2 TLSv1.3;\n' >"${EVIDENCE}/certificates/options-ssl-nginx.conf"
run openssl dhparam -out /etc/letsencrypt/ssl-dhparams.pem 2048
"${ENGINE}" exec "${NAME}-nginx" nginx -t
"${ENGINE}" exec "${NAME}-nginx" nginx -s reload

run mkdir -p /etc/letsencrypt/renewal-hooks/deploy
run sh -c 'printf "#!/bin/bash\nset -e\nbash /reload-hook\ndate -u +%%FT%%TZ >>/evidence/hooks.log\n" > /etc/letsencrypt/renewal-hooks/deploy/reload; chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload'
serials() {
  for host in "${HOSTS[@]}"; do
    local stored served
    stored="$(run openssl x509 -in "/etc/letsencrypt/live/${host}/cert.pem" -noout -serial)"
    served="$(run sh -c "echo | openssl s_client -connect '${host}:443' -servername '${host}' 2>/dev/null | openssl x509 -noout -serial")"
    [[ "${stored}" == "${served}" ]]
    printf '%s %s\n' "${host}" "${stored}"
  done
}
serials >"${EVIDENCE}/before.serials"

stage 'Scheduling ordinary certbot renew every minute; test-only due threshold'
for host in "${HOSTS[@]}"; do
  run sed -i '1i renew_before_expiry = 100 days' "/etc/letsencrypt/renewal/${host}.conf"
done
run sh -c 'printf "* * * * * certbot renew --non-interactive --no-random-sleep-on-renew --no-verify-ssl >>/evidence/renew.log 2>&1; date -u +\\%%FT\\%%TZ >>/evidence/cycles.log\n" >/etc/crontabs/root'
run crond -b -l 2

wait_cycles() {
  local expected="$1" deadline=$((SECONDS + 150))
  while [[ "$(wc -l <"${EVIDENCE}/cycles.log" 2>/dev/null || echo 0)" -lt "${expected}" ]]; do
    [[ "${SECONDS}" -lt "${deadline}" ]] || { cat "${EVIDENCE}/renew.log"; return 1; }
    sleep 5
  done
}
wait_cycles 1
serials >"${EVIDENCE}/after.serials"
for host in "${HOSTS[@]}"; do
  [[ "$(grep "^${host} " "${EVIDENCE}/before.serials")" != "$(grep "^${host} " "${EVIDENCE}/after.serials")" ]]
done
[[ "$(wc -l <"${EVIDENCE}/hooks.log")" -eq 2 ]]
for host in "${HOSTS[@]}"; do
  run sed -i '/^renew_before_expiry =/d' "/etc/letsencrypt/renewal/${host}.conf"
done
stage 'Waiting for next cron tick: certificates are not due, hook must not run'
wait_cycles 2
serials >"${EVIDENCE}/noop.serials"
cmp "${EVIDENCE}/after.serials" "${EVIDENCE}/noop.serials"
[[ "$(wc -l <"${EVIDENCE}/hooks.log")" -eq 2 ]]
grep -q 'not yet due for renewal' "${EVIDENCE}/renew.log"
stage 'PASS: real issuance, scheduled renewal, live TLS reload and no-op for both hosts'

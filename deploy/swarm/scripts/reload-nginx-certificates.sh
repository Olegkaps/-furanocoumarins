#!/usr/bin/env bash
set -euo pipefail

# Install in Certbot's renewal-hooks/deploy directory on the nginx host.
# An optional service name supports the existing configurable Swarm stack name.
service="${1:-furanocoumarins_nginx}"
containers="$(docker ps --filter "label=com.docker.swarm.service.name=${service}" --format '{{.ID}}')"

if [[ -z "${containers}" ]]; then
  echo "No running ${service} task on this host; renewed certificates were not reloaded." >&2
  exit 1
fi

for container in ${containers}; do
  docker exec "${container}" nginx -t
  docker exec "${container}" nginx -s reload
done

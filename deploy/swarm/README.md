# Production deploy: Docker Swarm

Stack definition for the furanocoumarins platform on a single VM. It uses
Docker Swarm for health checks, rolling updates, secrets, and overlay
networking. `authd` and its dedicated PostgreSQL database are private services;
only nginx publishes host ports.

For local development, use [docker-compose.local.yaml](../../docker-compose.local.yaml).

## Prerequisites

- Docker Engine with Swarm mode
- TLS certificates on the host (`/etc/letsencrypt`, managed by Certbot)
- Environment files under `env/` (generate with `./cli init_env` from repo root)
- `monitoring/grafana.ini` (also created by `./cli init_env`)
- Pushed images for the furanocoumarins backend and importer, auth-master, and
  PostgreSQL, each using a pinned digest or explicit non-latest version tag
- A production SMTP relay

## One production configuration file

```bash
cp deploy/swarm/production.conf.example deploy/swarm/production.conf
nano deploy/swarm/production.conf
```

This ignored file is the only deployment-specific input read by all
production commands. Do not write `export`, shell quotes, or shell expressions in it. Put
the public SPA origin, four pinned image references, SMTP address, and selected
legacy superuser in this file. Each image may use a `repository@sha256:...`
digest or an explicit non-`latest` version tag. Treating a version tag as
immutable is an operator and registry policy; only a digest is cryptographically
pinned. Floating `latest`, untagged images, and malformed references are rejected.
This changes deployment preflight only; fake-Docker shell tests cover the policy,
while application integration and browser behavior are unaffected.

The callback URLs are derived automatically as
`PUBLIC_APP_ORIGIN/admit` and `PUBLIC_APP_ORIGIN/register`; do not create
callback files. The initializer also:

- reads the existing PostgreSQL and Redis credentials from `env/*.env`;
- derives the legacy source DSN using the Swarm service name `postgres`;
- generates the auth-master database password and both encryption keys;
- forces `ALLOW_ORIGIN`, `DOMAIN_PREF`, and `ENV_TYPE=PROD` in the protected
  `go_auth_env` Docker secret;
- reads the SMTP password from `AUTH_SMTP_PASSWORD` or `MAIL_SECRET` in the
  already ignored `env/.env`.

Deployment preflight validates the stored callback labels, HTTPS URL shape,
exact paths, and origin consistency. It deliberately does not send HTTP
requests to those URLs: external load-balancer readiness and response time are
operator checks and cannot block `deploy.sh`.

No secret value is passed in an environment variable or command line. Docker
stores generated values directly from temporary mode-private files, which are
removed when initialization exits.

Structure-index rebuilds use a 30-second native fingerprint budget per batch
of up to 128 molecular values. Set `FURANO_STRUCTURE_BATCH_TIMEOUT` in the
backend environment (the Swarm `go_auth_env` secret) to a positive Go duration,
such as `60s`, when CPU limits require a longer batch budget. Invalid settings
fail the rebuild explicitly. The overall background build remains limited to
30 minutes, and interactive structure requests retain their three-second
native-worker deadline. Failed builds roll back their complete generation and
retry on a later structure request; logs include the failing batch and whether
the overall build deadline also expired.

## First production deployment

After cloning the repository, run this block from its root. These commands do
not require any exported deployment variables or hand-made secret files.

```bash
docker swarm init
go build -o cli ./cli
./cli init_env
cp deploy/swarm/production.conf.example deploy/swarm/production.conf
nano deploy/swarm/production.conf
nano env/.env
nano deploy/swarm/configs/nginx.conf

# Obtain TLS certificates for the API and Grafana hosts in nginx.conf.
sudo certbot certonly --standalone -d api.furan.example.com -d grafana.furan.example.com

./deploy/swarm/scripts/init-secrets.sh
./deploy/swarm/scripts/deploy.sh

# Run once after the first stack deploy to move legacy identities.
./deploy/swarm/scripts/run-auth-import.sh

docker stack ps furanocoumarins
docker service ls
```

`PUBLIC_APP_ORIGIN` is the separately hosted React SPA. The nginx configuration
uses the API and Grafana hosts instead; replace both example certificate names
with those nginx hosts. In `env/.env`, configure the production S3 and domain
mail values and set `MAIL_SECRET` (or add `AUTH_SMTP_PASSWORD`). The
initializer is idempotent: it reports existing secrets instead of replacing
them. Rotation is always explicit.

The deployment fails before contacting Swarm when the config is missing, an
image lacks a pinned digest or explicit non-latest version tag, a callback secret does not match the configured
SPA origin, or SMTP settings are absent. After `docker stack deploy`, the script
waits for local `authd` and `go-auth` health checks, so the following import
command cannot race auth-master schema initialization on the documented
single-VM Swarm. The stack uses list-form `depends_on`, which is accepted by
`docker stack deploy`; Swarm does not use dependency conditions for readiness,
so application startup ordering remains the deploy script's responsibility.

The backend creates and validates its PostgreSQL `chemdb` schema during
startup. Existing Cassandra data is imported once with the offline
`migrate-cassandra-postgres` command. Cassandra is not part of the new runtime
stack; retain the legacy service and its volume during cutover.

## Scientific-data migration with existing Swarm secrets

Before deploying the new stack, back up both databases. From this release's
checkout on an active Swarm manager, run:

```bash
make migration_1
```

No `production.conf`, database credentials, image publication, or application
deployment is required. The command builds a dedicated `Dockerfile.migration`
image locally and runs it on that manager. The normal backend image does not
contain the migration executable.

The default stack is `furanocoumarins`; for another stack use
`make migration_1 STACK_NAME=my-stack`. Its existing replicated services must be
`<stack>_cassandra`, `<stack>_postgres`, and `<stack>_go-auth`. The job discovers
the databases' overlay networks and mounts existing `postgres_user`,
`postgres_password`, and `postgres_db` secrets without reading their values into
the shell. This workflow supports private non-TLS PostgreSQL and Cassandra's
default port without authentication/TLS.

The command builds before touching the app, reserves a single migration job,
stops `go-auth`, waits for its tasks to stop, then migrates. Stop any additional
external writers yourself before running. Database service definitions and
volumes are not removed; PostgreSQL receives the migrated data. Concurrent migration processes are also excluded
by a PostgreSQL session lock.

On success, verify migrated data, then deploy the new PostgreSQL-only stack.
`go-auth` remains stopped on success and after any failure following shutdown;
the script never restarts the old application. Run migration before deploying
the PostgreSQL-only backend, and keep the existing Cassandra service available.
Keep the Cassandra backup/volume until the new application
is verified and backed up.

The job is retained for inspection. Before retrying, inspect its tasks and logs,
confirm it has stopped, and remove only the job (substitute your stack if needed):

```bash
docker service ps --no-trunc furanocoumarins_migration-1
docker service logs furanocoumarins_migration-1
docker service rm furanocoumarins_migration-1
```

A failed migration must be investigated before retrying or resuming writers.
The importer has a 30-minute deadline; the wrapper also bounds task waits and
stops an unfinished job on interruption or timeout while retaining evidence.

Standalone `FURANO_POSTGRES_DSN` configuration remains supported. For an existing
DSN secret, mount it and set `FURANO_POSTGRES_DSN_FILE` instead of component
settings; an explicit DSN takes precedence over the component settings.
Component mode defaults to port `5432` and SSL mode `require` when omitted.
`FURANO_CASSANDRA_HOST_FILE` is also supported. Never set both a direct
value and its `_FILE` counterpart. A specified missing or empty secret file is
an error, not permission to fall back to another value.

Metadata versions and dataset pins are backfilled automatically at migration
completion and backend startup. This does not fetch Google Sheets or publish
localhost drafts; incomplete historical definitions still need completion in
`/admin/metadata` before new imports.

### One-time metadata storage upgrade

Before the first canonical-metadata release, back up PostgreSQL and stop the old
backend and its imports. Do not run old and new writers concurrently: the old
release does not participate in the new migration lock. Deploy the matching
frontend and backend together.

The new backend automatically converts stored metadata during startup, before
serving requests or preparing indexes. Definitions, runtime column metadata and
source catalogs are converted in one transaction. Storage-version markers make
the conversion one-time per artifact, including datasets copied later by the
offline importer. Scientific rows, metadata version IDs and dataset pins do not
change. No manual SQL or workbook reimport is needed.

If conversion fails, its data changes and markers roll back; inspect the startup
error before retrying. Do not resume the old writers after a successful conversion.
Rolling back to a legacy-format backend requires restoring the corresponding
database backup; reverting only its image is incompatible with canonical metadata.

{% note alert %}

This Swarm stack does not contain or serve the React frontend. Before deploying
the backend stack, deploy the existing SPA at `PUBLIC_APP_ORIGIN` and configure
its web server to fall back to `index.html` for the exact
BrowserRouter routes `/admit` and `/register`. Verify both URLs from outside the
cluster. Secret initialization derives and validates the two routes; deployment
rechecks their labels and URL shape before changing the stack.

{% endnote %}

## One-shot legacy identity import

Back up both PostgreSQL databases first. The existing `postgres` service is the
source of legacy identities; `auth-postgres` is the target. Do not copy legacy
password hashes.

Deploying authd first is mandatory: its exact image initializes and verifies
the target schema. After the stack is healthy, run the side-owned importer. It
reads its image and stack name from `production.conf`:

```bash
./deploy/swarm/scripts/run-auth-import.sh
```

The script scales `go-auth` and `authd` to zero, waits until application writers
have stopped, then creates a non-restarting one-shot importer service from
`backend/admin/Dockerfile.importer`. The job
reads the source DSN, target DSN, and explicitly selected superuser through
Docker secret files. It restores the original replica counts on success,
failure, interruption, or timeout. Import failures are never retried
automatically. While the job runs, the wrapper follows its logs and periodically
prints the Swarm task state; the importer reports database connection, source
read, and target transaction stages without exposing credentials or identities.
`LEGACY_POSTGRES_CONTAINER_ID` identifies the already-running standalone source
container. The script creates a temporary attachable overlay, connects that
container as `legacy-postgres`, and attaches the importer to both the temporary
network and the stack's private network. Cleanup disconnects the source and
removes the temporary network. The importer uses `postgres`, database `mydb`,
and `legacy-postgres:5432`, while preserving the source secret's password and
connection options. This requires rebuilding only the importer image, not
rotating secrets or recreating persistent stack services.

After verifying the imported users, selected superuser, and passwordless login flow,
remove the migration-only secrets:

```bash
docker secret rm auth_source_database_url auth_selected_superuser
```

Neither secret is attached to the persistent stack. Recreate both explicitly
before an intentional idempotency check or migration rerun.

The importer uses a repeatable-read, read-only source transaction and an atomic
target transaction. Reruns are idempotent, but selected-superuser or source
fingerprint drift fails closed. Imported passwords remain unset unless the user
optionally completes forgot-password reset. Magic-link login can be repeated
indefinitely and grants normal role and superuser authority immediately. The
legacy production `role` column is ignored because all legacy accounts use the
same admin role; every imported account receives the auth-master admin role,
while only `FURANO_SUPERUSER` receives superuser authority. The source query
never reads `hashed_password`.

## Verify deployment

```bash
docker stack ps furanocoumarins
docker service ls
docker service logs furanocoumarins_go-auth --tail 50
```

Services expose only nginx (ports 80/443) on the host. Grafana is available via the sslip.io domain configured in [configs/nginx.conf](configs/nginx.conf).

## Certificate renewal

Certbot runs on the host. After renewal, reload nginx in the stack:

```bash
sudo certbot renew
docker service update --force furanocoumarins_nginx
```

Example cron entry (`crontab -e`):

```cron
0 3 * * * certbot renew --quiet && docker service update --force furanocoumarins_nginx
```

## Secrets rotation

Docker secrets are immutable. To rotate:

```bash
docker stack rm furanocoumarins
# Wait until `docker stack ps furanocoumarins` reports no stack.
docker secret rm go_auth_env
./deploy/swarm/scripts/init-secrets.sh
./deploy/swarm/scripts/deploy.sh
```

Or create new secrets with versioned names and update `stack.yaml` accordingly.

## Monitoring

Monitoring configs live in [monitoring/](../../monitoring/) and are bind-mounted into the stack:

- **Prometheus** — go-auth, nginx, PostgreSQL, Redis, Cassandra, VM (node-exporter), itself
- **Grafana** — dashboards in `monitoring/dashboards/` (Infrastructure overview, Nginx)
- **Loki + Promtail** — container logs (with `service` label for DBs) and host syslog from `/var/log`

Exporters: `postgres-exporter`, `redis-exporter`, `cassandra-exporter` (JMX), `node-exporter` (global, host mounts).

## Resource limits

CPU/memory limits in [stack.yaml](stack.yaml) are tuned for ~1 vCPU total. Adjust `deploy.resources.limits` if the VM is upgraded.

To disable Loki/Promtail and reduce load, comment out those services in `stack.yaml` before deploy.

## File layout

```
deploy/swarm/
├── stack.yaml           # production stack, including private authd services
├── production.conf.example # copy to ignored production.conf and edit once
├── configs/nginx.conf   # reverse proxy (Swarm service DNS)
└── scripts/
    ├── production-config.sh
    ├── init-secrets.sh
    ├── deploy.sh
    └── run-auth-import.sh
```

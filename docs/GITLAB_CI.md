# GitLab CI

The root `.gitlab-ci.yml` replaces the three GitHub Actions workflows. It runs
for pushes to the default branch (`main`) and merge requests targeting that
branch. Feature-branch pushes, tags and schedules do not create pipelines, so
opening a merge request does not duplicate its checks. Jobs retain their backend,
frontend and `junk-utils` path filters; editing the CI file runs all checks.
Backend checks also run when the root Makefile changes.

Backend jobs run golangci-lint 2.10, `go build`, the existing root
`make test-backend-container COMPOSE='docker compose'` target (native RDKit,
coverage gate and disposable PostgreSQL integration tests), and the production
Docker build. Frontend jobs keep the Oxlint correctness/no-eval errors,
suspicious/performance warnings and Next.js/Jest plugins, then build the
production image including TypeScript/Vite. Python jobs keep repository-wide Ruff
format/lint and mypy checks, triggered by `junk-utils` changes.

## Runner

Use a Linux Docker executor. Docker jobs use TLS-enabled Docker-in-Docker and
require `privileged = true` plus `volumes = ["/certs/client", "/cache"]` in the
runner's `[runners.docker]` configuration. GitLab.com hosted Linux runners support
this setup. The runner must share its `/builds` workspace with service containers
(the Docker executor default): the test Compose file bind-mounts the repository
into its test container. Custom build directories must also be shared with the
Docker service. Allow downloads from Docker Hub, GHCR, Go, npm and PyPI.

GitLab.com may require account identity verification before allowing pipelines
to run. A successful CI configuration lint does not bypass that account
requirement; complete any verification shown by GitLab before retrying a run.

Runner configuration and TLS details are documented in
[GitLab's Docker-in-Docker guide](https://docs.gitlab.com/ci/docker/using_docker_build/).
The pipeline uses GitLab's
[workflow rules](https://docs.gitlab.com/ci/yaml/workflow/) and
[path-based job rules](https://docs.gitlab.com/ci/jobs/job_rules/).

## Optional Docker Hub publication

Ordinary lint, tests and image builds require no publication variables. To enable
frontend publication, protect the default branch and set protected CI/CD
variables `PUBLISH_DOCKERHUB=true`, `DOCKER_USERNAME`, `DOCKERHUB_PROJECT_NAME`,
`DOCKERHUB_TOKEN` and `BACKEND_HOST`. Mask and hide the token; use masked variables
for the other values where GitLab permits it. Keep these values out of repository
files and disable CI debug tracing. `BACKEND_HOST` is compiled into the public
frontend bundle and must contain only the public backend URL.

Publication runs only after successful checks on protected default-branch pushes
that change frontend or CI files, with the opt-in and all variables present.
It preserves the existing Docker Hub target
`$DOCKER_USERNAME/$DOCKERHUB_PROJECT_NAME:$CI_COMMIT_SHA`; it does not deploy or
switch the production registry. Missing variables omit publication without
failing ordinary checks. Authentication uses `docker login --password-stdin`.

FROM golang:1.24.8-alpine3.22 AS build

ARG MINIO_COMMIT=9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a
ARG MC_COMMIT=7394ce0dd2a80935aded936b09fa12cbb3cb8096

ENV CGO_ENABLED=0

RUN apk add --no-cache git

RUN mkdir -p /out /src/minio \
    && cd /src/minio \
    && git init \
    && git remote add origin https://github.com/minio/minio.git \
    && git fetch --depth 1 origin "$MINIO_COMMIT" \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = "$MINIO_COMMIT" \
    && export MINIO_RELEASE=RELEASE \
    && go build -trimpath -tags kqueue \
      -ldflags "$(go run buildscripts/gen-ldflags.go 2025-10-15T17:29:55Z)" \
      -o /out/minio

RUN mkdir -p /src/mc \
    && cd /src/mc \
    && git init \
    && git remote add origin https://github.com/minio/mc.git \
    && git fetch --depth 1 origin "$MC_COMMIT" \
    && git checkout --detach FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = "$MC_COMMIT" \
    && export MC_RELEASE=RELEASE \
    && go build -trimpath -tags kqueue \
      -ldflags "$(go run buildscripts/gen-ldflags.go 2025-08-13T08:35:41Z)" \
      -o /out/mc

FROM alpine:3.22

RUN apk add --no-cache ca-certificates curl

COPY --from=build /out/minio /usr/local/bin/minio
COPY --from=build /out/mc /usr/local/bin/mc

EXPOSE 9000 9001
VOLUME ["/data"]

ENTRYPOINT ["minio"]

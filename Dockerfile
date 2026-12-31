# syntax=docker/dockerfile:1.7
# The web interface built with Node, embedded into one static Go binary, and
# the worker that speaks RDP, run as an unprivileged user on a distroless base.

# These two stages run on the builder's own platform and compile for the target,
# which is much faster than emulating it.
FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /src/web
RUN corepack enable
COPY web/ ./
RUN pnpm install --frozen-lockfile
COPY api/ /src/api/
RUN mkdir -p /src/internal/webui/dist && pnpm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY migrations/ migrations/
COPY --from=web /src/internal/webui/dist/ internal/webui/dist/
# The build context has no .git, so the version comes in as arguments.
ARG VERSION=dev
ARG COMMIT=
ARG DATE=
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" -o /out/viewport ./cmd/viewport \
 && mkdir /out/data

# The worker has C and C++ in it (OpenH264, ring), so this stage runs as the
# target. A release brings ready ones from machines of each kind instead:
# --build-context worker=<directory with out/amd64 and out/arm64>.
FROM rust:1.94.1-slim-bookworm AS worker
RUN apt-get update && apt-get install -y --no-install-recommends g++ make nasm git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY native/viewport-worker/ ./
ARG TARGETARCH
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git \
    --mount=type=cache,id=worker-$TARGETARCH,target=/src/target \
    cargo build --release --locked && install -D target/release/viewport-worker /out/$TARGETARCH/viewport-worker

# The worker needs glibc and libstdc++, which this base has.
FROM gcr.io/distroless/cc-debian12:nonroot
ARG TARGETARCH
COPY --from=worker /out/$TARGETARCH/viewport-worker /usr/local/bin/viewport-worker
COPY --from=build /out/viewport /usr/local/bin/viewport
# An empty /data owned by the nonroot user: a new named volume copies this
# ownership, so the server can write its database there.
COPY --from=build --chown=65532:65532 /out/data /data
COPY LICENSE NOTICE /usr/share/doc/viewport/
ENV VIEWPORT_HTTP_LISTEN=0.0.0.0:8090 \
    VIEWPORT_DATA_DIR=/data
VOLUME /data
EXPOSE 8090
USER nonroot:nonroot
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["/usr/local/bin/viewport", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/viewport"]
CMD ["serve"]

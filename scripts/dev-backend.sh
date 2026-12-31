#!/bin/sh
# Builds and runs the server for development behind the Vite dev server, with
# every module on. DEV_PUBLIC is the origin browsers use: the Vite server's.
set -eu
cd "$(dirname "$0")/.."
go build -o bin/viewport ./cmd/viewport
export VIEWPORT_HTTP_LISTEN="${VIEWPORT_HTTP_LISTEN:-127.0.0.1:8097}"
export VIEWPORT_HTTP_EXTERNAL_URL="${DEV_PUBLIC:-http://127.0.0.1:5173}"
export VIEWPORT_HTTP_TRUSTED_PROXIES="${VIEWPORT_HTTP_TRUSTED_PROXIES:-127.0.0.1/32}"
export VIEWPORT_DATA_DIR="${VIEWPORT_DATA_DIR:-.data/dev}"
export VIEWPORT_LOG_FORMAT="${VIEWPORT_LOG_FORMAT:-text}"
export VIEWPORT_BOOTSTRAP_PASSWORD="${VIEWPORT_BOOTSTRAP_PASSWORD:-development-only}"
export VIEWPORT_FEATURES_MCP="${VIEWPORT_FEATURES_MCP:-true}"
export VIEWPORT_FEATURES_PULSE="${VIEWPORT_FEATURES_PULSE:-true}"
export VIEWPORT_FEATURES_WEBHOOKS="${VIEWPORT_FEATURES_WEBHOOKS:-true}"
exec ./bin/viewport serve

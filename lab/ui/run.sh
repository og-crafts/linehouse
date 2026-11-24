#!/bin/bash
# Drives the built app in a virtual display: lab/ui/run.sh smoke.py (needs `vite build` + `cargo build -p outreach --features tauri/custom-protocol`)
cd "$(dirname "$0")/../.."; mkdir -p "${OUT:=/tmp/outreach-shots}"
exec podman run --rm --network host --shm-size 512m -v "$PWD:/app:ro" -v "$OUT:/out" outreach-ui timeout "${T:-200}" python3 "/app/lab/ui/$1"

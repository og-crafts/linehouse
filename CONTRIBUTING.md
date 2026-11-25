# Contributing

Bug reports, ideas and pull requests are welcome. For anything larger than a small fix, open an issue first.
Security problems go to the address in [SECURITY.md](SECURITY.md).

## Set up

Node.js 22, Rust (stable) and, on Linux:
`libwebkit2gtk-4.1-dev libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev libssl-dev libudev-dev patchelf`

    npm ci
    npm run tauri dev

## Before you open a pull request

    npm run typecheck && npm test && npm run build
    cargo test --workspace
    lab/up.sh 3.6 && LINEHOUSE_LAB=1 cargo test -p linehouse-core --test live -- --test-threads=1   # needs Podman

One change per pull request, with a test. `crates/core` has no UI and no Tauri; keep it that way. Secrets go into the
core and never come back out to the window.

Text in the app and docs is plain and about what the person can do. Other tools are named only as formats we import.

MIT licensed; contributions are released under the same licence.

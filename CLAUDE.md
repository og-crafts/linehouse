# Linehouse (OGCrafts)

Desktop app for working on servers: Tauri 2, React/TypeScript, Rust. Start with [STATUS.md](STATUS.md) "Resume here".

- `crates/core`: everything real (no UI, no Tauri). `src-tauri`: thin commands. `rdp`: separate helper program, its own
  workspace, because its crypto crates cannot be built with the SSH ones. `src`: the window. `lab`: test servers.
- Secrets go into the core and never come back to the window. No telemetry. Strict content policy, no eval.
- Folder sync must never carry anything that runs, opens or trusts (see `sync.rs`).
- Native tmux needs 3.2+. Terminals on WebKitGTK use the plain renderer (WebGL stayed blank).
- Public copy never compares with another product; other tools are named only as import formats.
- Follow the `desktop-pipeline` skill. `kit/` and `src/tokens.css` are copied or generated: never edit them here; `desk sync`.

## Commands
Node is in `~/.local/node/bin`, Cargo in `~/.cargo/bin` (neither on PATH). The homelab runs out of memory easily:
`CARGO_BUILD_JOBS=2 nice`, one build at a time.

    npx tsc --noEmit && npx vitest run && npx vite build
    cargo test -p linehouse-core --lib
    lab/up.sh 3.6 && LINEHOUSE_LAB=1 cargo test -p linehouse-core --test live -- --test-threads=1   # skips silently without the variable
    cargo build -p linehouse --features tauri/custom-protocol && lab/ui/run.sh walk.py   # real app, virtual display; also walk2, walk3, walk4 (suggestions), walk5 (pages); `lab/ui/all.sh` builds and runs them

walk3 needs `podman run -d --name linehouse-rdp -p 127.0.0.1:3390:3390 linehouse-rdp-lab` and `rdp/target/debug/linehouse-rdp` copied
to `target/debug/`. Images: `podman build -t linehouse-ui lab/ui`, `-t linehouse-rdp-lab lab/rdp`.

## Git and tracking
Identity: OG Crafts <ogcrafts20@gmail.com> (owner, 2026-11-30; older commits use the og-crafterr noreply address, leave them). `GH_TOKEN=$(gh auth token --user og-crafts) gh ...`.
Push, merge, tag and publish only when the owner asks; work on branches with PRs from here on.
Board: `KAN_BOARD=p35otqw248q2 ~/bin/kan show`. Keep it, STATUS.md and memory current at the end of a session.

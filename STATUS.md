# Status (2026-11-24 night)

Private, local only. Codename OutReach (public name open). Plan: ../docs/2026-11-24-product-plan.md

- Core (Rust) written: store, vault, host keys, terminals, local shells, SSH, SFTP, tunnels, imports, native tmux.
  10 unit tests passed before SSH/tmux/files/tunnels/imports were added; the rest COMPILES (one warning) but its
  unit tests and tests/live.rs HAVE NOT RUN yet.
- Desktop shell (src-tauri) and UI written; shell never compiled; icons missing. UI: 13 logic tests passed before the
  last fixes (tunnels.ts, Files.tsx type error); typecheck, build and tests to be rerun.
- Next: `OUTREACH_LAB=1 cargo test --test live -- --test-threads=1` (lab/up.sh 3.6, then 3.2a and 3.0a), fix, icons,
  build the shell, try it, then CI/updater/telemetry/docs as in Dispatch, then phases 5-8.
- Blocker: the homelab was out of memory (load 60-90) from other sessions' builds.

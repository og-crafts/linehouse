# Status (2026-11-25)

Private, local git only, nothing pushed or published. Codename OutReach (public name open).
Plan: ../docs/2026-11-24-product-plan.md. tmux proof: ../spike-tmux/RESULT.md.

## Works, and how it was checked (Linux homelab only)
| Part | Check |
|---|---|
| Core | `cargo test -p outreach-core --lib` |
| SSH, jump, host keys, files, folders, tunnels, keys, X11 setup, native tmux 3.2a/3.4/3.6 | `lab/up.sh <version>` then `OUTREACH_LAB=1 cargo test -p outreach-core --test live -- --test-threads=1` (WITHOUT the variable they skip and still say ok); 3.0a refusal: `OUTREACH_OLD=1` |
| The built app in a virtual display | `vite build`, `cargo build -p outreach --features tauri/custom-protocol`, `lab/ui/run.sh walk.py` / `walk2.py` / `walk3.py` / `flood.py` (image: `podman build -t outreach-ui lab/ui`) |
| RDP | `lab/rdp` (FreeRDP shadow server, NLA), helper alone: `lab/rdp/try.py`. Copy `rdp/target/debug/outreach-rdp` to `target/debug/` first |
| Window logic | `npx vitest run` |

## Decisions made while building
- Native tmux needs 3.2; older servers get a plain shell (3.0a lost a line under load).
- WebKitGTK uses the plain terminal renderer: WebGL stayed blank after a resize.
- RDP is a separate program (`rdp/`, own workspace): its crypto crates cannot be built with russh's. NLA required by
  default; without it the server's certificate is not checked, so that is an opt-in per session.
- No telemetry at all. VNC password is typed each time (the VNC engine runs in the window).
- Folder sync never carries passwords; a session whose target changed does not receive the saved one.

## Not done
- Never run on Windows or macOS. No real Windows RDP server, serial device, or X11 program tried end to end.
- Plan items missing: `-CC` takeover, autocomplete, file compare, image viewer, SCP fallback, FTP/FTPS, Mosh, RSH, XDMCP,
  Windows X server add-on, OS keychain unlock, encrypted secrets file for sync, agent forwarding on Windows, FIDO2
  direct, RDP clipboard/drives/sound, FTP/SFTP/Telnet/NFS/VNC/cron/iperf servers, packet capture, Unix tools pack,
  settings per folder/host, moving a tab between windows, managed defaults, portable build, translations, site.
- `cargo fuzz` of parsers, outside security review.

## Owner
Public name; GitHub repo; update key; signing; Windows/Mac testing; X server licence. `../spike-tmux/dbg.py` is a leftover
to delete. Remove the plan's reference URLs before anything is public.

# Status (2026-11-25)

Private repo og-crafts/linehouse (since 2026-11-25). Named Linehouse by the owner 2026-11-25 (codename was OutReach; the local folder still is). Trademarks and domain not checked.
Plan: ../docs/2026-11-24-product-plan.md. tmux proof: ../spike-tmux/RESULT.md.

## Resume here (2026-11-25)
1. Code: `~/projects/outreach/app` (branch main = https://github.com/og-crafts/linehouse, private). Board:
   OG Crafts workspace, board "Linehouse" (see CLAUDE.md), plus a card on "Apps".
2. First CI run (45539741636): window tests, Rust tests and tmux 3.2a/3.4/3.6 green; installers built for Windows, macOS
   (universal) and Linux x64/ARM64, none tried. The `rust` job hit its 30-minute limit during clippy, so the run shows
   cancelled; limit now 60, not rerun yet. Installers build on main, tags and manual runs only; PRs run
   tests only (paid minutes; use `[skip ci]` for docs). Dependabot PRs #1-#6 are open and unmerged: #3 (React) fails tests,
   #6 (rand) fails everywhere, #4/#5 (vault crypto) need a check that existing vaults still open.
3. Next, in order: try `Linehouse_0.1.0_x64-setup.exe` (in the Predator's Downloads since 2026-11-25, from that run, not yet installed) (nothing has ever run on Windows or macOS); fix what
   that finds; finish the open review items; then the "Not done" list, starting with phase 1-4 gaps.
4. Open review items: uploading a folder again stops at files already there; tmux pane could imitate control lines
   (unconfirmed); sync delete leaves unused vault entries; RDP frame joining copies too much.

## Works, and how it was checked (Linux homelab only)
| Part | Check |
|---|---|
| Core | `cargo test -p linehouse-core --lib` |
| SSH, jump, host keys, files, folders, tunnels, keys, X11 setup, native tmux 3.2a/3.4/3.6 | `lab/up.sh <version>` then `LINEHOUSE_LAB=1 cargo test -p linehouse-core --test live -- --test-threads=1` (WITHOUT the variable they skip and still say ok); 3.0a refusal: `LINEHOUSE_OLD=1` |
| The built app in a virtual display | `vite build`, `cargo build -p linehouse --features tauri/custom-protocol`, `lab/ui/run.sh walk.py` / `walk2.py` / `walk3.py` / `flood.py` (image: `podman build -t linehouse-ui lab/ui`) |
| RDP | `lab/rdp` (FreeRDP shadow server, NLA), helper alone: `lab/rdp/try.py`. Copy `rdp/target/debug/linehouse-rdp` to `target/debug/` first |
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
Trademark and domain check; update key; signing; Windows/Mac testing; X server licence. `../spike-tmux/dbg.py` is a leftover
to delete (a safety check stopped Claude). Remove the plan's reference URLs before anything is public.

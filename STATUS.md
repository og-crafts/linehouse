# Status (2026-11-26)

Private repo og-crafts/linehouse (since 2026-11-25). Named Linehouse by the owner 2026-11-25 (codename was OutReach; the local folder still is). Trademarks and domain not checked.
Plan: ../docs/2026-11-24-product-plan.md. tmux proof: ../spike-tmux/RESULT.md.

## Resume here (2026-11-26)
**All approved screens built, branch `feature/screens` (pushed 2026-11-26, no PR), on top of `feature/autocomplete-kit`.**
Windows-only build run 45752475635 green; installer in the Predator's Downloads as `Linehouse_0.1.0_x64-setup-screens.exe`
(SHA-256 074b069b…0bc31, matched after copying), not tried yet; it replaced the autocomplete one. Pages are tabs (`pages` in App.tsx):
Home + first start, New session, groups, find anything (Ctrl+Shift+P), two-sided files (pause, compare, conflicts), tunnels, snippets drawer, run on many,
keys, workspaces, logs (search), tools, import, sync review, settings, editor tab, sign-in steps and server-key screen in the terminal, reopen-work
with tmux previews, lost-connection bar over the old screen, production paste, remote desktop bar, drag-and-drop upload into the file panel.
Core: `group.rs` (groups.json stays on this computer; own value wins; "-" = no key, jump "" = direct), `places.rs` (the window reaches only below a
folder chosen in a system dialog), `Stop` pause, `Over`, `sync::decide` (target, production, deletion, both-changed and hosts landing in a group that
lends something wait for the person), `Ask::step`, secrets saved only after the sign-in worked. Checked on Linux: see the branch's last commits.
Not checked: Windows, macOS, system dialogs (picked folders are prepared in the walk), a drop from a real file manager, full screen.
Differences from the design: no "show files beside the terminal" per session (it is one setting); editor has no "open in my editor";
two-sided files always has this computer on one side; no "use another key" on the sign-in box. Pictures: ../docs/screens-2026-11-25.
Walks: `lab/ui/all.sh [walk ...]` builds and runs; walk5 = the pages.
**Family kit** (pipeline `~/projects/desktop-pipeline`): merged into `feature/workbench` (pushed). This branch,
`feature/autocomplete-kit` (pushed, no PR), is that plus `feature/autocomplete` with conflicts resolved: 65 window tests, walk, walk2, walk4 pass on Linux.
`feature/autocomplete` itself is unchanged: go on from this branch, or merge it there. The overlay's inset must equal `.xt`'s padding (8px).
Not checked: live core tests, Windows, macOS. `desk gate --rust` does not pass yet: clippy warnings in code that was there.
-  **Smart autocomplete, branch `feature/autocomplete` (pushed, no PR, on top of `feature/workbench`).** No shell hook: `src/core/assist.ts` (pure)
   reads the line off the screen after a recognised prompt, `src/ui/Assist.tsx` follows one terminal. A line is suggested for, completed
   or remembered only when the keys typed here equal the screen (`follow`). Sources: history per host (history.json, 0600, this computer
   only, command-like lines without secrets), folders, git branches, package.json scripts, snippets, common commands. Off: production (opt-in),
   Type to all, recording, full-screen programs, after keys like arrows or the shell's own Tab. Tab is taken only while the list shows (Esc, then Tab =
   the shell's). Checked: 47 window tests, walk4, independent review (fixed; left: whole-folder listings, Esc/Tab as approved).
   Windows build with both (run 45660155851): replaced by the screens installer 2026-11-26.
0. **Workbench redesign, branch `feature/workbench` (pushed, no PR).** Owner approved the design (graphite default, Grove as second look):
   https://claude.ai/artifact/H6JyjprscsnKyN865GrpQN, copy in `../docs/design-2026-11-25`. Built: new look, tool bar, files/hosts side
   panel that follows the terminal's folder, status strip. Checked on Linux: all walks (walk, walk2, walk3), 32 core, 11 live (tmux 3.2a, 3.6), 32 window tests;
   independent review, findings fixed. NEXT: Windows build for the owner to try, then smart autocomplete, then the other screens
   (Home tab, new-session page, two-sided files, tunnels, run on many, group settings, logs, settings still the old dialogs, restyled).
   How it works: plain shell folder = /proc/<pid>/cwd of the shell found under this connection's sshd (`crates/core/src/host.rs`), tmux
   = `refresh-client -B` (nothing is typed into a shell). Hide side = Ctrl+Shift+B (Ctrl+B is tmux's own key). Known limits: after
   `sudo -i`/`su`/nested ssh the folder of the first shell shows; status only for Linux servers, no per-host off switch;
   `cd here` types the line wherever the terminal is, Enter is the person's. Fixed on the way: keys could overtake each other
   (`typeTo`), keys typed before a shell opened were lost, a reconnect asked about tmux again.
   Open: `tmux_slow_pane_recovers` lost one line once on tmux 3.2a under heavy load, with and without this branch.
1. Code: `~/projects/outreach/app` (branch main = https://github.com/og-crafts/linehouse, private). Board:
   OG Crafts workspace, board "Linehouse" (see CLAUDE.md), plus a card on "Apps".
2. First CI run (45539741636): window tests, Rust tests and tmux 3.2a/3.4/3.6 green; installers built for Windows, macOS
   (universal) and Linux x64/ARM64, none tried. The `rust` job hit its 30-minute limit during clippy, so the run shows
   cancelled; limit now 60, not rerun yet. Installers build on main, tags and manual runs only; PRs run
   tests only (paid minutes; use `[skip ci]` for docs). Dependabot: #2, #3, #6 closed 2026-11-25; open: #1 (Tauri CLI, merge
   after a rerun), #4 and #5 (vault crypto, check that existing vaults still open first).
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

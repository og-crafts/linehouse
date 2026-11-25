# Security

Linehouse holds passwords and keys, and connects to servers people depend on. Reports about anything that could expose
them are answered first.

## Reporting a problem

Please do not open a public issue. Write to **hello@ogcrafts.cloud** with what you found, the version, the steps, and
what someone could do with it. Use made-up values, never real secrets. You will get a reply within a few days. Once a
fix is out we credit you in the release notes, unless you would rather not be named.

Only the newest release gets fixes.

## What counts

- A changed host key being accepted, or a first connection going ahead without asking.
- A saved password, passphrase or key reaching the window, a log, or a file it should not be in.
- Output from a server acting as key presses, opening a link, or reading the clipboard without being asked.
- A remote file name choosing where a download lands.
- A tunnel or built-in server reachable from other computers when it was set to this computer only.
- An imported file that runs code or changes settings.

Typing a command on a server, and what that command then does, is not a vulnerability.

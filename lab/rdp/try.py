#!/usr/bin/env python3
"""Drives the RDP helper by itself: sign in, get a picture, type."""
import json, struct, subprocess, sys, time, threading
pw = sys.argv[1] if len(sys.argv) > 1 else "tess-password"
p = subprocess.Popen([__file__.rsplit("/", 3)[0] + "/rdp/target/debug/linehouse-rdp"] if "/" in __file__ else ["../../rdp/target/debug/linehouse-rdp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
p.stdin.write(json.dumps({"host": "127.0.0.1", "port": 3390, "user": "tess", "password": pw, "width": 1024, "height": 768, "allowTls": len(sys.argv) > 2}).encode() + b"\n"); p.stdin.flush()
n = {}; last = [time.time()]
def rd():
    while True:
        h = p.stdout.read(4)
        if len(h) < 4: return
        d = p.stdout.read(struct.unpack("<I", h)[0]); n[d[0]] = n.get(d[0], 0) + 1; last[0] = time.time()
        if d[0] == 5: print("end:", d[1:].decode()); return
        if d[0] == 1 and n[1] == 1: print("size", struct.unpack("<6H", d[1:13]))
t = threading.Thread(target=rd, daemon=True); t.start(); time.sleep(6); print("messages", n)
if p.poll() is None:
    def ev(b): p.stdin.write(b.ljust(9, b"\0")); p.stdin.flush()
    ev(struct.pack("<BHHHh", 3, 0x0800, 100, 100, 0)); ev(struct.pack("<BHHHh", 3, 0x9000, 100, 100, 0)); ev(struct.pack("<BHHHh", 3, 0x1000, 100, 100, 0)); time.sleep(.5)
    for c in (0x23, 0x17, 0x1c): ev(bytes([1, 0, c])); ev(bytes([1, 1, c]))
    time.sleep(2); print("after typing", n); p.stdin.close(); time.sleep(3); print("exit", p.poll())

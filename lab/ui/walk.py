import sys, os, shutil; sys.path.insert(0, "/app/lab/ui")
from wd import App
import time
H = "/tmp/home"; os.makedirs(H + "/.ssh", exist_ok=True)
shutil.copy("/app/lab/key", H + "/.ssh/id_ed25519"); os.chmod(H + "/.ssh/id_ed25519", 0o600)
a = App(H)
# xterm draws on canvas or DOM; the accessible buffer is read through screen reader mode, switched on below
def term(): return a.js("return [...document.querySelectorAll('.page:not(.hidden) .xterm')].map(x=>(x.querySelector('.xterm-accessibility-tree')||x.querySelector('.xterm-rows')||{}).innerText||'').join('\\n----\\n')")
def ran(cmd, want, t=10):
    a.keys(cmd + ""); a.wait(lambda: want in term().replace("\n", ""), t, f"{want!r} after {cmd!r}; terminal: {term()[-800:]!r}")
try:
    a.btn("Settings"); a.click("//label[contains(.,'Screen reader')]"); a.btn("Done")
    a.btn("New session"); a.type("//label[starts-with(.,'Host')]/input", "127.0.0.1"); a.type("//label[starts-with(.,'Port')]/input", "2231"); a.type("//label[starts-with(.,'User')]/input", "tess"); a.type("//label[starts-with(.,'Name')]/input", "lab"); a.type("//label[starts-with(.,'Private key')]/input", "~/.ssh/id_ed25519"); a.btn("Save")
    a.shot("2-hosts"); a.btn("lab"); a.btn("Trust and connect", 20); print("connected")
    a.btn("Start “linehouse”", 20); a.find("//span[contains(.,'tmux: linehouse')]"); time.sleep(1.5)
    ran("echo a$((40+2))", "a42"); print("tmux typing ok"); a.shot("3-tmux")
    a.click("//div[contains(@class,'subtabs')]//button[normalize-space(.)='Split right']"); a.wait(lambda: len(a.js("return [...document.querySelectorAll('.tmPane')].map(x=>1)")) == 2, 10, "split"); time.sleep(1)
    ran("echo b$((1+1))z", "b2z"); print("tmux split ok"); a.shot("4-tmux-split")
    folder = lambda: a.js("return (document.querySelector('input[aria-label=Folder]')||{}).value||''")
    a.find("//section[@aria-label='Remote files']//li", 15); a.wait(lambda: folder() == "/home/tess", 10, "home folder " + folder())
    a.js("document.querySelector('.xt.on textarea').focus()"); ran("mkdir -p '/tmp/fol low' && cd '/tmp/fol low' && echo w$((3*3))", "w9"); a.wait(lambda: folder() == "/tmp/fol low", 10, "follow tmux " + folder()); print("files follow tmux ok"); a.shot("5-files")
    a.wait(lambda: "CPU" in a.text() and "Memory" in a.text() and "Reply" in a.text(), 15, "status strip"); print("status strip ok")
    a.btn("Home folder"); a.wait(lambda: folder() == "/home/tess", 8, "home " + folder()); time.sleep(3); assert folder() == "/home/tess", "browsing away must stay"
    a.btn("cd here"); a.wait(lambda: "cd /home/tess" in term(), 6, "cd typed " + term()[-300:]); assert folder() == "/home/tess"; a.keys("\ue007"); ran("pwd; echo v$((4*4))", "v16"); print("cd here ok")
    a.btn("New folder"); a.type("//dialog//input", "made here"); a.btn("OK"); a.find("//li//span[normalize-space(.)='made here']"); a.btn("New file"); a.type("//dialog//input", "empty.txt"); a.btn("OK"); a.find("//li//span[normalize-space(.)='empty.txt']"); print("mkdir, new file ok")
    a.btn("Hide side panel"); a.wait(lambda: a.has("//aside[contains(@class,'gone')]"), 5, "hidden"); a.btn("Show side panel"); a.find("//section[@aria-label='Remote files']//li", 15)
    a.btn("Tunnels"); a.type("//label[starts-with(.,'Listen port')]/input", "28022"); a.type("//label[starts-with(.,'To port')]/input", "22"); a.btn("Add tunnel"); a.btn("Start"); a.find("//b[contains(.,'on')]")
    import socket; s = socket.create_connection(("127.0.0.1", 28022), 5); b = s.recv(20); assert b.startswith(b"SSH-2.0"), b; print("tunnel ok"); a.btn("Tunnels")
    a.btn("New local shell"); time.sleep(1.5); ran("echo l$((5*5))x", "l25x"); print("local shell ok")
    a.click("//div[@class='tabs']//button[normalize-space(.)='Split down']"); time.sleep(1.5); ran("echo m$((6*6))x", "m36x"); print("local split ok")
    a.btn("Type to all"); ran("echo n$((7*7))x", "n49x"); a.wait(lambda: term().count("n49x") >= 2, 10, "type to all"); print("type to all ok"); a.shot("6-splits")
    a.btn("More"); a.btn("About"); time.sleep(.5); a.shot("7-about"); a.btn("Close")
    a.close(); time.sleep(2)
    # reopen: saved session is there, the tmux session goes on
    a = App(H); a.btn("lab", 15); a.click("//button[starts-with(normalize-space(.),'Open “linehouse”')]", 20); time.sleep(2); a.wait(lambda: "a42" in term(), 10, "tmux content after reopen " + term()[-500:]); print("reopen ok"); a.shot("8-reopened")
    for k in ("graphite-day", "grove", "grove-day"):
        a.btn("Settings"); a.js("const s=document.querySelector('dialog select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,arguments[0]);s.dispatchEvent(new Event('change',{bubbles:true}))", k); a.btn("Done"); time.sleep(.6); a.shot("9-" + k)
finally: a.close()

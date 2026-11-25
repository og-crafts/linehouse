# Suggestions while typing, in a plain shell and in tmux
import sys, os, shutil, json, glob; sys.path.insert(0, "/app/lab/ui")
from wd import App
import time
H = "/tmp/home"; os.makedirs(H + "/.ssh", exist_ok=True)
shutil.copy("/app/lab/key", H + "/.ssh/id_ed25519"); os.chmod(H + "/.ssh/id_ed25519", 0o600)
a = App(H); TAB, DOWN, ESC, ENTER = "\ue004", "\ue015", "\ue00c", "\ue007"
def term(): return a.js("return [...document.querySelectorAll('.page:not(.hidden) .xterm-rows')].map(x=>x.innerText).join('\\n----\\n')")
def hints(): return a.js("return [...document.querySelectorAll('.page:not(.hidden) .hint')].map(x=>x.innerText.replace(/\\n/g,' | '))")
def see(want, t=8): a.wait(lambda: any(want in h for h in hints()), t, f"{want!r} in {hints()}; {term()[-300:]!r}")
def none(sec=1.2): time.sleep(sec); assert not hints(), hints()
def ran(cmd, want, t=12): a.keys(cmd + ENTER); a.wait(lambda: want in term().replace("\n", ""), t, f"{want!r}: {term()[-500:]!r}")
def clear(): a.ctrl("u"); time.sleep(.5)
def common(kind):
    ran("mkdir -p /tmp/sg/site /tmp/sg/src '/tmp/sg/si zz'; touch /tmp/sg/notes.md; cd /tmp/sg; echo q$((1+6))", "q7"); time.sleep(4)
    a.keys("cd si"); see("cd site/"); see("cd si\\ zz/"); a.shot(f"a-{kind}"); a.keys(TAB); a.wait(lambda: "cd si\\ zz/" in term() or "cd site/" in term(), 5, "tab"); none(); clear()
    a.keys("git st"); see("git status"); a.keys(DOWN + DOWN); a.keys(ESC); none(.6); clear()
    ran("echo remem$((2+2))bered", "remem4bered"); time.sleep(2.5); a.keys("echo rem"); see("History"); a.keys(TAB); time.sleep(.6); n = term().count("remem4bered"); a.keys(ENTER); a.wait(lambda: term().count("remem4bered") > n, 8, "history run"); print(kind, "folders, commands, history ok")
    ran("read -s -p 'Password: ' x; echo got${#x}", "Password:"); a.keys("git st"); none(); a.keys(ENTER); a.wait(lambda: "got6" in term(), 6, "read -s")
    a.keys("export API_TOKEN=abc123" + ENTER); time.sleep(1); a.keys("cat" + ENTER); time.sleep(.5); a.keys("git st"); none(); a.keys(ENTER); a.ctrl("c"); time.sleep(.6)
    a.keys("printf '\\e[?1049hx@y:~$ '; cat; printf '\\e[?1049l'" + ENTER); time.sleep(1.5); a.keys("git st"); none(); a.wait(lambda: "x@y:~$ git st" in term(), 4, "full screen " + term()[-200:]); a.ctrl("c"); time.sleep(.5); a.keys("printf '\\e[?1049l'" + ENTER); time.sleep(1); print(kind, "quiet for passwords, programs and editors ok")
    a.keys("git s"); see("git status"); a.keys("ta" + TAB); time.sleep(1); l = [x for x in term().replace("\xa0", " ").split("\n") if "git s" in x][-1]; assert l.rstrip().endswith(("git sta", "git stash", "git status")), l; clear(); print(kind, "Tab on letters still in flight ok")
    a.keys("git sta"); see("git status"); a.keys("x"); none(.8); a.keys("\ue003"); see("git status"); clear()
try:
    a.btn("New session"); a.type("//label[starts-with(.,'Host')]/input", "127.0.0.1"); a.type("//label[starts-with(.,'Port')]/input", "2231"); a.type("//label[starts-with(.,'User')]/input", "tess"); a.type("//label[starts-with(.,'Name')]/input", "lab"); a.type("//label[starts-with(.,'Private key')]/input", "~/.ssh/id_ed25519"); a.btn("Save")
    a.btn("lab"); a.btn("Trust and connect", 20); a.btn("Plain shell", 20); time.sleep(2); common("shell")
    time.sleep(2.5); f = glob.glob(H + "/**/history.json", recursive=True); t = open(f[0]).read(); assert "API_TOKEN" not in t and "abc123" not in t and "remem" in t, t; print("no secret kept; file mode", oct(os.stat(f[0]).st_mode & 0o777))
    a.keys("git st"); see("git status"); a.btn("Off for this host"); none(.5); clear(); a.keys("git st"); none(); clear(); a.btn("Settings"); time.sleep(.5); a.shot("a-settings"); a.js("[...document.querySelectorAll('dialog button')].find(x=>x.textContent==='Suggest again on every host').click()"); a.btn("Done"); a.js("document.querySelector('.xt.on textarea').focus()"); a.keys("git st"); see("git status"); clear(); print("off and on ok")
    a.btn("Hosts"); a.click("//nav//button[normalize-space(.)='lab']"); a.click("//div[contains(@class,'page') and not(contains(@class,'hidden'))]//button[starts-with(normalize-space(.),'Start')]", 20); a.find("//span[contains(.,'tmux: linehouse')]"); time.sleep(2); common("tmux")
finally: a.close()

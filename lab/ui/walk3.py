import sys, os, shutil; sys.path.insert(0, "/app/lab/ui")
from wd import App
import time
H = "/tmp/home"; os.makedirs(H + "/.ssh", exist_ok=True)
shutil.copy("/app/lab/key", H + "/.ssh/id_ed25519"); os.chmod(H + "/.ssh/id_ed25519", 0o600)
a = App(H)
def new(kind, name, **f):
    a.btn("New session"); a.js("const s=document.querySelector('dialog select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,arguments[0]);s.dispatchEvent(new Event('change',{bubbles:true}))", kind)
    for k, v in f.items(): a.type(f"//label[starts-with(normalize-space(.),'{k.replace('_',' ')}')]/input", v)
    a.type("//label[starts-with(.,'Name')]/input", name); a.btn("Save"); a.find(f"//button[normalize-space(.)='{name}']")
try:
    new("rdp", "win", Host="127.0.0.1", Port="3390", User="tess")
    a.btn("win"); a.type("//dialog//input", "tess-password"); a.btn("Continue"); a.wait(lambda: "1024 × 768" in a.text() or " × " in a.text(), 20, "picture"); time.sleep(2)
    c = a.find("//canvas"); a.s_("POST", f"/element/{c}/click", {}); time.sleep(.5); a.keys("hello rdp"); time.sleep(3); a.shot("r1"); print("picture", a.js("const c=document.querySelector('canvas');return [c.width,c.height]"))
    a.click("//span[contains(@class,'tab on')]/button[2]"); a.btn("Hosts"); a.click("//nav//button[normalize-space(.)='win']"); a.type("//dialog//input", "wrong"); a.btn("Continue"); a.wait(lambda: "LOGON_FAILURE" in a.text(), 20, "refusal"); print("wrong password refused"); a.shot("r2")
finally: a.close()

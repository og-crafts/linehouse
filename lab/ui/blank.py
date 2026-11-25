import sys, os, shutil; sys.path.insert(0, "/app/lab/ui")
from wd import App
import time
H = "/tmp/home"; os.makedirs(H + "/.ssh", exist_ok=True)
shutil.copy("/app/lab/key", H + "/.ssh/id_ed25519"); os.chmod(H + "/.ssh/id_ed25519", 0o600)
a = App(H)
try:
    a.btn("New session"); a.type("//label[starts-with(.,'Host')]/input", "127.0.0.1"); a.type("//label[starts-with(.,'Port')]/input", "2231"); a.type("//label[starts-with(.,'User')]/input", "tess"); a.type("//label[starts-with(.,'Name')]/input", "lab"); a.type("//label[starts-with(.,'Private key')]/input", "~/.ssh/id_ed25519"); a.btn("Save")
    a.btn("lab"); a.btn("Trust and connect", 20); a.click("//button[contains(.,'“linehouse”')]", 20); time.sleep(3); a.shot("b0")
    a.btn("Files"); time.sleep(.3); a.shot("b1"); time.sleep(4); a.shot("b2")
    print(a.js("return [...document.querySelectorAll('.xterm')].map(x=>[x.querySelectorAll('canvas').length, x.querySelector('.xterm-screen').style.cssText])"))
    a.keys("echo hey"); time.sleep(2); a.shot("b3")
finally: a.close()

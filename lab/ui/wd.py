"""A tiny WebDriver client for the built app (WebKitGTK). Runs inside the linehouse-ui container."""
import base64, json, os, subprocess, time, urllib.request, urllib.error
K = "element-6066-11e4-a52e-4f735466cecf"
class App:
    def __init__(s, home="/tmp/home"):
        os.makedirs(home, exist_ok=True)
        env = dict(os.environ, HOME=home, XDG_DATA_HOME=home + "/data", TAURI_WEBVIEW_AUTOMATION="true", DISPLAY=":39", LIBGL_ALWAYS_SOFTWARE="1", WEBKIT_DISABLE_DMABUF_RENDERER="1", NO_AT_BRIDGE="1", SHELL="/bin/bash")
        s.x = subprocess.Popen(["Xvfb", ":39", "-screen", "0", "1400x900x24"], stderr=subprocess.DEVNULL); time.sleep(1)
        s.d = subprocess.Popen(["dbus-run-session", "WebKitWebDriver", "--port=4471"], env=env, stdout=open("/tmp/wd.log", "w"), stderr=subprocess.STDOUT); time.sleep(2)
        r = s.q("POST", "/session", {"capabilities": {"alwaysMatch": {"webkitgtk:browserOptions": {"binary": "/app/target/debug/linehouse"}}}})
        s.sid = r["sessionId"]
    def q(s, m, p, b=None):
        d = None if b is None and m == "GET" else json.dumps(b or {}).encode()
        try:
            with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:4471" + p, d, {"Content-Type": "application/json"}, method=m), timeout=60) as r: return json.load(r)["value"]
        except urllib.error.HTTPError as e: raise RuntimeError(e.read().decode()[:600])
    def s_(s, m, p, b=None): return s.q(m, f"/session/{s.sid}{p}", b)
    def js(s, code, *a): return s.s_("POST", "/execute/sync", {"script": code, "args": list(a)})
    def find(s, xp, t=10):
        end = time.time() + t
        while True:
            l = [e for e in s.s_("POST", "/elements", {"using": "xpath", "value": xp})]
            if l: return l[0][K]
            if time.time() > end: s.shot("fail"); raise AssertionError("not found: " + xp + "\n" + s.text()[:1500])
            time.sleep(.15)
    def has(s, xp): return bool(s.s_("POST", "/elements", {"using": "xpath", "value": xp}))
    def click(s, xp, t=10):
        try: s.s_("POST", f"/element/{s.find(xp, t)}/click", {})
        except RuntimeError: s.shot("fail"); raise
    def btn(s, name, t=10): s.click(f"//button[normalize-space(.)='{name}' or @aria-label='{name}']", t)
    def type(s, xp, text):
        e = s.find(xp); s.s_("POST", f"/element/{e}/clear", {}); s.s_("POST", f"/element/{e}/value", {"text": text})
    def keys(s, text):
        acts = []
        for c in text: acts += [{"type": "keyDown", "value": c}, {"type": "keyUp", "value": c}]
        s.s_("POST", "/actions", {"actions": [{"type": "key", "id": "k", "actions": acts}]})
    def ctrl(s, c):
        C = "\ue009"; s.s_("POST", "/actions", {"actions": [{"type": "key", "id": "k", "actions": [{"type": "keyDown", "value": C}, {"type": "keyDown", "value": c}, {"type": "keyUp", "value": c}, {"type": "keyUp", "value": C}]}]})
    def pick(s, xp, v):
        e = s.find(xp); s.js("const s=arguments[0];Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,arguments[1]);s.dispatchEvent(new Event('change',{bubbles:true}))", {K: e}, v)
    def host(s, name, kind="SSH", key="~/.ssh/id_ed25519", log=False, **f):
        """Makes a session on the New session page and leaves Home in front."""
        s.btn("New session"); P = "//section[@aria-label='New session']"; s.click(P + f"//button[normalize-space(.)='{kind}']")
        for k, v in f.items(): s.type(P + f"//label[starts-with(normalize-space(.),'{k.replace('_', ' ')}')]/input", v)
        s.type(P + "//label[starts-with(.,'Name')]/input", name)
        if kind == "SSH" and key: s.find(P + f"//option[@value='{key}']"); s.pick(P + "//label[starts-with(.,'Sign in with')]/select", key)
        if log: s.click(P + "//summary"); s.click(P + "//label[contains(.,'Keep a log')]/input")
        s.btn("Save only"); s.find(f"//button[@aria-label='Connect {name}']")
    def open(s, name): s.click("//button[normalize-space(.)='Home']"); s.click(f"//button[@aria-label='Connect {name}' or @aria-label='Reopen {name}']")
    def text(s): return s.js("return document.body.innerText")
    def wait(s, fn, t=15, what=""):
        end = time.time() + t
        while time.time() < end:
            if fn(): return
            time.sleep(.2)
        s.shot("fail"); raise AssertionError("timed out: " + what + "\n" + s.text()[:1500])
    def shot(s, n):
        open(f"/out/{n}.png", "wb").write(base64.b64decode(s.s_("GET", "/screenshot")))
    def close(s):
        try: s.q("DELETE", f"/session/{s.sid}")
        except Exception: pass
        s.d.terminate(); s.x.terminate()

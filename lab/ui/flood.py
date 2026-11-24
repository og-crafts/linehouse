import sys, os; sys.path.insert(0, "/app/lab/ui")
from wd import App
import time
a = App("/tmp/h2")
try:
    a.btn("Settings"); a.btn("Done"); a.btn("New local shell"); time.sleep(2)
    t = time.time(); a.keys("seq 1 3000000; echo do''ne1")
    def rows(): return a.js("return (document.querySelector('.xterm-rows')||{}).innerText||''")
    time.sleep(1); t0 = time.time(); a.js("return 1"); print("ui answer during flood ms", int((time.time() - t0) * 1000))
    a.wait(lambda: "done1" in rows(), 150, "flood end"); print("seconds for 23 MB", round(time.time() - t, 1)); a.shot("flood")
finally: a.close()

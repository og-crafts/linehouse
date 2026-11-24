import sys; sys.path.insert(0, "/app/lab/ui")
from wd import App
import time
a = App()
try:
    a.find("//h1"); a.shot("1-start"); print("start ok")
    a.type("//input[contains(@class,'search')]", "tess@127.0.0.1:2231")
    a.wait(lambda: "SHA256:" in a.text(), 15, "host key"); a.shot("2-hostkey"); print("host key ok"); print(a.text()[-600:])
finally: a.close()

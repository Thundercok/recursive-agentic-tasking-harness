import sys; sys.path.insert(0,"/private/tmp/claude-501/s/594467894127/scratchpad"); from base import *
parts=[{"id":p["id"],"parent":p["parent"],"label":{"Ocr":"OCR","Local ai":"Local AI","Ecp":"ecp"}.get(p["label"],p["label"]),"about":p["about"],"files":p["files"],"at":p["last"]["at"]} for p in sorted(d["parts"],key=lambda p:-p["last"]["at"]) if p["id"]]
data={"project":d["project"],"about":d["about"],"now":int(now),"parts":parts}
t=open(SP+"/hexproto/template3.html").read().replace("/*DATA*/",json.dumps(data,ensure_ascii=False).replace("<","\\u003c")); open(SP+"/hexproto/v3.html","w").write(t); print(len(t))

import sys,ast,re; sys.path.insert(0,"/private/tmp/claude-501/s/594467894127/scratchpad"); from base import *
root=Path("~/Documents/Github/embodied-crossmodal-perception").expanduser(); out=[]
def first(t): 
    t=" ".join((t or "").strip().split("\n\n")[0].split()); m=re.match(r"(.{12,}?[.!?])(\s|$)",t); t=m.group(1) if m else t; return t.rstrip(".")[:110]
def add(id,parent,kind,label,about,at,**k): out.append(dict(id=id,parent=parent,kind=kind,label=label,about=about,at=at,**k))
def code(body,parent,at,depth=0):
    for n in body:
        if isinstance(n,(ast.ClassDef,ast.FunctionDef,ast.AsyncFunctionDef)) and not n.name.startswith("__"):
            i=f"{parent}#{n.name}"; add(i,parent,"code",n.name,first(ast.get_docstring(n)),at)
            if isinstance(n,ast.ClassDef) and depth<2: code(n.body,i,at,depth+1)
for p in sorted(d["parts"],key=lambda p:-p["last"]["at"]):
    if p["id"]: add(p["id"],p["parent"] or "root","part",{"Ocr":"OCR","Local ai":"Local AI","Ecp":"ecp"}.get(p["label"],p["label"]),p["about"],p["last"]["at"])
    for f,at in p["files"]:
        q=root/f; about=""
        if q.suffix==".py":
            try: m=ast.parse(q.read_text(encoding="utf-8")); about=first(ast.get_docstring(m))
            except Exception: m=None
        elif q.suffix==".md": t=q.read_text(encoding="utf-8",errors="replace"); h=re.findall(r"(?m)^#\s+(.+)$",t); about=first(h[0]) if h else ""
        add(f,p["id"] or "root","file",q.name,about,at)
        if q.suffix==".py" and m: code(m.body,f,at)
        if q.suffix==".md":
            for j,h in enumerate(re.findall(r"(?m)^##\s+(.+)$",t)): add(f"{f}#{j}",f,"code",re.sub(r"[*`]","",h)[:44],"",at)
data={"project":d["project"],"about":d["about"],"now":int(now),"nodes":out}
from collections import Counter; print(Counter(o["kind"] for o in out))
t=open(SP+"/hexproto/template5.html").read().replace("/*LAND*/",open(SP+"/hexproto/land.js").read()).replace("/*DATA*/",json.dumps(data,ensure_ascii=False,separators=(",",":")).replace("<","\\u003c")); open(SP+"/hexproto/v5.html","w").write(t); print(len(t))

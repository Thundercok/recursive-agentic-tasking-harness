import sys,time
from pathlib import Path
from rat import repo_graph as g
from rat.config import load_config; from rat.store import WorkspaceStore
root=Path("~/Documents/Github/embodied-crossmodal-perception").expanduser(); d=g.repo_graph(WorkspaceStore(load_config()),root)
out=Path(sys.argv[1]); (out/"map").mkdir(parents=True,exist_ok=True); P={p["id"]:p for p in d["parts"]}; day=lambda t: time.strftime("%Y-%m-%d",time.localtime(t))
name=lambda i:i.replace("/","-")+".md"
L=[f"# {d['project']}","",d["about"],""]
for p in d["parts"]:
    if p["parent"]=="": 
        L.append(f"- [{p['label']}](map/{name(p['id'])}): {p['about']}")
        L+= [f"  - [{k['label']}](map/{name(k['id'])}): {k['about']}" for k in d["parts"] if k["parent"]==p["id"]]
(out/"MAP.md").write_text("\n".join(L)+"\n")
for p in d["parts"]:
    if not p["id"]: continue
    kids=[k for k in d["parts"] if k["parent"]==p["id"]]
    up=f"[{P[p['parent']]['label']}]({name(p['parent'])})" if p["parent"] else f"[{d['project']}](../MAP.md)"
    B=[f"# {p['label']}","",p["about"],"",f"Thuộc: {up}"]
    if kids: B+=["","## Bên trong",""]+[f"- [{k['label']}]({name(k['id'])}): {k['about']}" for k in kids]
    B+=["","## File",""]+[f"- `{f}`"+(f": {h}" if (h:=g._hint(root/f)) else "") for f,_ in p["files"][:12]]
    if p["last"]["at"]: B+=["",f"Sửa lần cuối: {day(p['last']['at'])}"+(f", {p['last']['subject']}" if p["last"]["subject"] else "")]
    (out/"map"/name(p["id"])).write_text("\n".join(B)+"\n")

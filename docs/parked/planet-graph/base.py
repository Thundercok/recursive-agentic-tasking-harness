import json,math,html,sys,time,random,importlib.util
from pathlib import Path
SP="/private/tmp/claude-501/s/594467894127/scratchpad"; sys.path.insert(0,".")
sp=importlib.util.spec_from_file_location("rg",SP+"/repo_graph_parked.py"); g=importlib.util.module_from_spec(sp); sp.loader.exec_module(g)
from rat.config import load_config; from rat.store import WorkspaceStore
d=g.repo_graph(WorkspaceStore(load_config()),Path("~/Documents/Github/embodied-crossmodal-perception").expanduser()); P={p["id"]:p for p in d["parts"]}; now=time.time()
W,H=943,690; esc=html.escape; pi=math.pi; cos,sin=math.cos,math.sin
def nm(p): return {"ecp/ocr":"OCR","ecp/local_ai":"Local AI","ecp":"ecp"}.get(p["id"],p["label"])
def wrap(t,n):
    out=[""]
    for w in t.split():
        if len(out[-1])+len(w)+1>n and out[-1]: out.append(w)
        else: out[-1]=(out[-1]+" "+w).strip()
    return out
def T(x,y,s,c,a="middle",f=None): return f'<text x="{x:.1f}" y="{y:.1f}" class="{c}" style="text-anchor:{a}{";fill:"+f if f else ""}">{esc(s)}</text>'
def heat(t):
    h=(now-t)/3600; return 1 if h<3 else .55 if h<24 else .28 if h<72 else .13
def save(n,body,css="",bg="#121211"): open(f"{SP}/{n}.html","w").write(f'<body style="margin:0;background:{bg}"><svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}"><defs><radialGradient id="g"><stop offset="0" stop-color="#FF9A73" stop-opacity=".55"/><stop offset=".4" stop-color="#D97757" stop-opacity=".18"/><stop offset="1" stop-color="#D97757" stop-opacity="0"/></radialGradient><radialGradient id="w"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient><radialGradient id="haze"><stop offset="0" stop-color="#D97757" stop-opacity=".13"/><stop offset="1" stop-color="#D97757" stop-opacity="0"/></radialGradient></defs><style>text{{font-family:-apple-system,Inter,sans-serif;paint-order:stroke;stroke:{bg};stroke-width:4px;stroke-linejoin:round}}.n{{font-size:13.5px;font-weight:600;fill:#F5F5F2}}.m{{font-size:12.5px;font-weight:600;fill:#EDEDE8}}.a{{font-size:11.5px;fill:#A9A9A0}}.h{{font-size:17px;font-family:Georgia,serif;fill:#FFF6F1}}{css}</style>{body}</svg></body>')

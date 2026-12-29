import json,math,html,sys,time,random
from pathlib import Path
sys.path.insert(0,"."); from rat import repo_graph as g; from rat.config import load_config; from rat.store import WorkspaceStore
SP="/private/tmp/claude-501/s/594467894127/scratchpad"
d=g.repo_graph(WorkspaceStore(load_config()),Path("~/Documents/Github/embodied-crossmodal-perception").expanduser()); P={p["id"]:p for p in d["parts"]}; now=time.time()
W,H=943,690; esc=html.escape; N={"ecp/ocr":"OCR","ecp/local_ai":"Local AI"}
def wrap(t,n):
    out=[""]
    for w in t.split():
        if len(out[-1])+len(w)+1>n and out[-1]: out.append(w)
        else: out[-1]=(out[-1]+" "+w).strip()
    return out
def age(t):
    m=max(0,(now-t)/60); return f"{int(m)}m" if m<60 else f"{int(m/60)}h" if m<1440 else f"{int(m/1440)}d"
def T(x,y,s,c,a="middle",f=None): return f'<text x="{x:.1f}" y="{y:.1f}" class="{c}" style="text-anchor:{a}{";fill:"+f if f else ""}">{esc(s)}</text>'
DEF='''<defs><radialGradient id="sun" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#4A2217"/><stop offset=".72" stop-color="#8A412B"/><stop offset=".95" stop-color="#CF6D4E"/><stop offset="1" stop-color="#E88F70"/></radialGradient>
<radialGradient id="halo"><stop offset=".60" stop-color="#D97757" stop-opacity=".34"/><stop offset="1" stop-color="#D97757" stop-opacity="0"/></radialGradient>
<radialGradient id="hot" cx=".28" cy=".42" r=".85"><stop offset="0" stop-color="#F3B59C"/><stop offset=".4" stop-color="#D97757"/><stop offset="1" stop-color="#6A2F1E"/></radialGradient>
<radialGradient id="warm" cx=".28" cy=".42" r=".85"><stop offset="0" stop-color="#B9836F"/><stop offset=".5" stop-color="#84503F"/><stop offset="1" stop-color="#3A2219"/></radialGradient>
<radialGradient id="cold" cx=".28" cy=".42" r=".85"><stop offset="0" stop-color="#8E8D86"/><stop offset=".5" stop-color="#57564F"/><stop offset="1" stop-color="#262622"/></radialGradient>
<radialGradient id="live" cx=".28" cy=".42" r=".85"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".45" stop-color="#C9C8C0"/><stop offset="1" stop-color="#4F4E48"/></radialGradient>
<radialGradient id="done" cx=".28" cy=".42" r=".85"><stop offset="0" stop-color="#B8E2CC"/><stop offset=".45" stop-color="#5E9F80"/><stop offset="1" stop-color="#1F3A2D"/></radialGradient></defs>
<style>text{font-family:-apple-system,Inter,sans-serif;paint-order:stroke;stroke:#141413;stroke-width:4px;stroke-linejoin:round}.n{font-size:13.5px;font-weight:600;fill:#F5F5F2}.m{font-size:12px;font-weight:600;fill:#E4E4DD}.a{font-size:11.5px;fill:#B3B3AA}.t{font-size:10.5px;fill:#7F7F77}.h{font-size:21px;font-family:Georgia,serif;fill:#FFF6F1;stroke:none}.b{font-size:12px;fill:#FFE3D8;stroke:none}</style>'''
random.seed(4); stars="".join(f'<circle cx="{random.uniform(0,W):.0f}" cy="{random.uniform(0,H):.0f}" r="{random.choice([.6,.6,.8,1.1])}" fill="#fff" fill-opacity="{random.uniform(.08,.35):.2f}"/>' for _ in range(120))
def ball(x,y,r,k): return (f'<circle cx="{x}" cy="{y}" r="{r*2}" fill="url(#halo)"/>' if k in("hot","live") and r>5 else "")+f'<circle cx="{x}" cy="{y}" r="{r}" fill="url(#{k})"/>'
def tone(p): h=(now-p["last"]["at"])/3600; return "hot" if h<2 else "warm" if h<36 else "cold"
def size(p): return 5+math.sqrt(p["fileCount"])*3.6
SX,SY,SR=-168,345,330
def sun(name,about):
    o=f'<circle cx="{SX}" cy="{SY}" r="{SR*1.5}" fill="url(#halo)" opacity=".5"/><circle cx="{SX}" cy="{SY}" r="{SR}" fill="url(#sun)"/>'
    ls=wrap(name,12); y=SY-14*len(ls)-24
    for i,l in enumerate(ls): o+=T(14,y+i*24,l,"h","start")
    for i,l in enumerate(wrap(about,21)): o+=T(14,y+len(ls)*24+4+i*16,l,"b","start")
    return o
def arc(r): return f'<circle cx="{SX}" cy="{SY}" r="{r}" fill="none" stroke="#fff" stroke-opacity=".13"/>'
def on(r,y): return SX+math.sqrt(r*r-(y-SY)**2)
def planet(x,y,p,wd=20,side="b"):
    r=size(p); o=ball(x,y,r,tone(p)); ls=wrap(p["about"],wd); 
    o+=T(x,y+r+18,N.get(p["id"],p["label"]),"n")
    for i,l in enumerate(ls): o+=T(x,y+r+33+i*14,l,"a")
    return o+T(x,y+r+34+len(ls)*14,age(p["last"]["at"]),"t")
b=[stars]
for r in (445,700,985): b.append(arc(r))
for i,y in ((0,118),(1,556)): b.append(planet(on(445,y),y,P[["docs","scripts"][i]],16))
ex,ey=on(700,345),345; b.append(ball(ex,ey,30,"hot")); b.append(T(ex,ey+48,"ecp","n")+T(ex,ey+63,"phần lõi","a"))
kids=sorted([p for p in d["parts"] if p["parent"]=="ecp"],key=lambda p:-p["last"]["at"]); 
R1=172; b.append(f'<circle cx="{ex}" cy="{ey}" r="{R1}" fill="none" stroke="#fff" stroke-opacity=".16"/>')
for i,p in enumerate(kids):
    a=-math.pi/2+i*2*math.pi/len(kids); x,y=ex+R1*math.cos(a),ey+R1*math.sin(a); r=4+math.sqrt(p["fileCount"])*2.6
    b.append(ball(x,y,r,tone(p))); ls=wrap(p["about"],17)
    up=y<ey-120
    y0=y-r-10-len(ls)*13 if up else y+r+15
    b.append(T(x,y0,N.get(p["id"],p["label"]),"m"))
    for j,l in enumerate(ls): b.append(T(x,y0+13+j*13,l,"a"))
for y,k in ((92,"android"),(248,"tests"),(424,"server"),(580,"demo")): b.append(planet(on(985,y),y,P[k],19))
b.append(sun(d["project"].replace("-"," "),d["about"]))
def save(n,body): open(f"{SP}/{n}.html","w").write(f'<body style="margin:0;background:#141413"><svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}">{DEF}{body}</svg></body>')
save("orb1","".join(b))
# 2: inside one chat while agents work (an example)
C={"ok":"#6FB592","bad":"#E06C65","now":"#F5F5F2"}
def rings(x,y,r,laps):
    o=""
    for i,(s,part) in enumerate(laps):
        q=r+9+i*7; o+=f'<circle cx="{x}" cy="{y}" r="{q}" fill="none" stroke="#fff" stroke-opacity=".10" stroke-width="3"/>'
        L=2*math.pi*q; o+=f'<circle cx="{x}" cy="{y}" r="{q}" fill="none" stroke="{C[s]}" stroke-width="3" stroke-linecap="round" stroke-dasharray="{L*part:.1f} {L:.1f}" transform="rotate(-90 {x} {y})"/>'
        if s=="now": a=-math.pi/2+part*2*math.pi; o+=f'<circle cx="{x+q*math.cos(a):.1f}" cy="{y+q*math.sin(a):.1f}" r="4.5" fill="#fff"/>'
    return o
b=[stars]+[arc(r) for r in (560,880)]
x,y=on(560,345),300; x=on(560,y); OR=128
b.append(f'<circle cx="{x}" cy="{y}" r="{OR}" fill="none" stroke="#fff" stroke-opacity=".16"/>')
b.append(rings(x,y,30,[("bad",1),("bad",1),("now",.55)])+ball(x,y,30,"live")); 
b.append(T(x,y+78,"Cảnh báo lặp khi đứng yên","n")+T(x,y+93,"round 3 · running the check","a"))
for a,t,s,l,k in ((-2.25,"Tìm chỗ gây lặp","done",[("ok",1)],"done"),(-.75,"Viết test đứng yên","round 2",[("bad",1),("now",.35)],"live")):
    mx,my=x+OR*math.cos(a),y+OR*math.sin(a); b.append(rings(mx,my,10,l)+ball(mx,my,10,k)+T(mx,my-36,t,"m")+T(mx,my-22-1,s,"a") if False else rings(mx,my,10,l)+ball(mx,my,10,k)+T(mx,my-46,t,"m")+T(mx,my-32,s,"a"))
x2=on(880,190); b.append(rings(x2,190,20,[("ok",1)])+ball(x2,190,20,"hot")+T(x2,190+50,"Gộp hai cảnh báo cùng hướng","n")+T(x2,190+65,"needs you","a",f="#E58A6D"))
x3=on(880,500); b.append(rings(x3,500,15,[("ok",1)])+ball(x3,500,15,"done")+T(x3,500+44,"Giải thích phần này","n")+T(x3,500+59,"done","a"))
b.append(sun("Arbitration",P["ecp/arbitration"]["about"])); save("orb2","".join(b))

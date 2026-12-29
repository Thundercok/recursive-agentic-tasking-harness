import sys; sys.path.insert(0,"/private/tmp/claude-501/s/594467894127/scratchpad"); from base import *
CX,CY=452,345; L=[];G=[];D=[];X=[]
def wheel(x,y,r,fs,dot=3.1,ring=True):
    n=len(fs); 
    if ring: L.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="none" stroke="#D97757" stroke-opacity=".28"/>')
    for i,(f,t) in enumerate(fs):
        a=-pi/2+i*2*pi/n; q,w=x+r*cos(a),y+r*sin(a); h=heat(t)
        if h==1: G.append(f'<circle cx="{q:.1f}" cy="{w:.1f}" r="{dot*3.6}" fill="url(#g)"/>')
        D.append(f'<circle cx="{q:.1f}" cy="{w:.1f}" r="{dot}" fill="{"#FFC2A8" if h==1 else "#D97757"}" fill-opacity="{1 if h==1 else h+.12}"/>')
def core(x,y,r,h): 
    if h==1: G.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r*3.4}" fill="url(#g)"/>')
    D.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="#121211" stroke="#D97757" stroke-opacity="{max(h,.35)}" stroke-width="1.8"/><circle cx="{x:.1f}" cy="{y:.1f}" r="{r*.42}" fill="#FFC2A8" fill-opacity="{max(h,.3)}"/>')
def link(x0,y0,x1,y1,h,b=0): 
    mx,my=(x0+x1)/2-(y1-y0)*b,(y0+y1)/2+(x1-x0)*b
    L.append(f'<path d="M{x0:.1f},{y0:.1f}Q{mx:.1f},{my:.1f} {x1:.1f},{y1:.1f}" fill="none" stroke="#D97757" stroke-opacity="{.16+.5*(h==1)}" stroke-width="1.3"/>')
def rad(p): n=max(1,len(p["files"])); return max(9,n*8.6/(2*pi))
def label(x,y,r,p,w,up): 
    ls=wrap(p["about"],w); y0=y-r-11-len(ls)*13 if up else y+r+19
    X.append(T(x,y0,nm(p),"m")); [X.append(T(x,y0+14+i*13,l,"a")) for i,l in enumerate(ls)]
G.append(f'<circle cx="{CX}" cy="{CY}" r="430" fill="url(#haze)"/>')
ex,ey=CX-158,CY; kids=sorted([p for p in d["parts"] if p["parent"]=="ecp"],key=lambda p:-p["last"]["at"]); tops=sorted([p for p in d["parts"] if p["parent"]=="" and p["id"]!="ecp"],key=lambda p:-p["last"]["at"])
link(CX,CY,ex,ey,1); order=[4,3,5,2,6,1,7,0,8]; order=[7,5,3,1,0,2,4,6,8]
slots=[(-2,-1.0)]  # fan of nine, mirrored about the axis
for i in range(9):
    a=pi+(i-4)*(pi*1.36/8); rx,ry=(208,252); x,y=ex+30+rx*cos(a)*(1),ey+ry*sin(a); p=kids[order[i]]; h=heat(p["last"]["at"]); link(ex,ey,x,y,h,.06*(1 if i<4 else -1 if i>4 else 0)); r=rad(p); wheel(x,y,r,p["files"]); core(x,y,4.2,h); label(x,y,r,p,16,y<ey-40)
core(ex,ey,9,1); X.append(T(ex,ey+30,"ecp","n")+T(ex,ey+45,"phần lõi","a"))
for i,(x,y) in enumerate(((600,150),(690,262),(640,560),(690,430),(520,92),(522,600))):
    p=[P[k] for k in("docs","tests","android","scripts","server","demo")][i]; h=heat(p["last"]["at"]); link(CX,CY,x,y,h,.05*(1 if y<CY else -1)); r=rad(p); wheel(x,y,r,p["files"]); core(x,y,5,h); label(x,y,r,p,17,y<CY-120)
# an example: a chat below Scripts, two chats below it, their rounds as wheels of steps
C={"o":"#7CC7A0","b":"#E8746C","n":"#FFFFFF","-":"#45453F"}
def loop(x,y,r,path,t,s,c="#A9A9A0",up=False):
    n=max(8,len(path)); L.append(f'<circle cx="{x}" cy="{y}" r="{r}" fill="none" stroke="#fff" stroke-opacity=".16"/>')
    for i in range(n):
        k=path[i] if i<len(path) else "-"; a=-pi/2+i*2*pi/n; q,w=x+r*cos(a),y+r*sin(a)
        if k=="n": G.append(f'<circle cx="{q:.1f}" cy="{w:.1f}" r="15" fill="url(#w)"/>')
        D.append(f'<circle cx="{q:.1f}" cy="{w:.1f}" r="{4.4 if k=="n" else 3.3}" fill="{C[k]}"/>')
        if i+1<len(path): b=a+2*pi/n; L.append(f'<path d="M{q:.1f},{w:.1f}A{r},{r} 0 0 1 {x+r*cos(b):.1f},{y+r*sin(b):.1f}" stroke="{C[k]}" stroke-opacity=".8" stroke-width="1.8" fill="none"/>')
    yy=y-r-24 if up else y+r+19; X.append(T(x,yy,t,"m")+T(x,yy+14,s,"a",f=c))
def wl(x0,y0,x1,y1): L.append(f'<path d="M{x0},{y0}L{x1},{y1}" stroke="#fff" stroke-opacity=".35" stroke-dasharray="1.5 4" stroke-width="1.6" stroke-linecap="round"/>')
wl(706,425,798,400); wl(835,364,867,268); wl(834,420,872,530)
loop(826,392,27,"obobon","Sửa bài đo đêm","round 3"); loop(872,250,17,"oooooooo","Tìm chỗ sai số","done",up=True); loop(878,548,17,"obon","Viết lại báo cáo","round 2")
core(CX,CY,13,1); 
for i,l in enumerate(("embodied","crossmodal","perception")): X.append(T(CX,CY+38+i*19,l,"h"))
save("sa","".join(G+L+D+X))

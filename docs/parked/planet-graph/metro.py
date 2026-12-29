import sys; sys.path.insert(0,"/private/tmp/claude-501/s/594467894127/scratchpad"); from base import *
A="#D97757"; B="#6FA8C9"; K="#7CC7A0"; o=[];s=[];x=[]
def line(pts,c,w=4.5,r=26,dash="",op=1):
    q=f"M{pts[0][0]},{pts[0][1]}"
    for i in range(1,len(pts)-1):
        a,b,e=pts[i-1],pts[i],pts[i+1]; u=math.dist(a,b); v=math.dist(b,e); k=min(r,u/2,v/2)
        q+=f"L{b[0]+(a[0]-b[0])*k/u:.1f},{b[1]+(a[1]-b[1])*k/u:.1f}Q{b[0]},{b[1]} {b[0]+(e[0]-b[0])*k/v:.1f},{b[1]+(e[1]-b[1])*k/v:.1f}"
    q+=f"L{pts[-1][0]},{pts[-1][1]}"; o.append(f'<path d="{q}" fill="none" stroke="{c}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="{dash}" stroke-opacity="{op}"/>')
def stop(X,Y,p=None,c="#F5F5F2",r=7.5,fill="#161615"): 
    h=heat(p["last"]["at"]) if p else 1
    s.append(f'<circle cx="{X}" cy="{Y}" r="{r}" fill="{"#F5F5F2" if h==1 and p else fill}" stroke="{c}" stroke-width="3.2" stroke-opacity="{1 if h>.2 else .5}"/>')
def lab(X,Y,p,w=15,up=False,a="middle",dx=0):
    ls=wrap(p["about"],w); y0=Y-20-len(ls)*13 if up else Y+26; 
    if a!="middle": y0=Y-2-(len(ls)-1)*6
    x.append(T(X+dx,y0,nm(p),"m",a)); [x.append(T(X+dx,y0+14+i*13,l,"a",a)) for i,l in enumerate(ls)]
Y1=250; kids=sorted([p for p in d["parts"] if p["parent"]=="ecp"],key=lambda p:-p["last"]["at"])
# the project's line across, ecp's line above it as a loop line
line([(60,430),(905,430)],A); 
for X,k in zip((190,330,470,610,750,880),("docs","scripts","tests","android","server","demo")): stop(X,430,P[k],A); lab(X,430,P[k],16,up=k=='scripts')
line([(110,430),(110,140),(640,140),(640,300),(215,300)],B,r=44)
pos=[(110,225),(215,140),(350,140),(485,140),(640,220),(575,300),(455,300),(335,300),(215,300)]
for (X,Y),p in zip(pos,kids):
    stop(X,Y,p,B)
    if X==110: lab(X,Y,p,14,a="start",dx=18)
    elif X==640: lab(X,Y,p,14,a="start",dx=18)
    else: lab(X,Y,p,13,up=Y<200)
s.append(f'<circle cx="110" cy="430" r="10" fill="#161615" stroke="#F5F5F2" stroke-width="3.6"/>'); x.append(T(110,462,"ecp","n")+T(110,477,"phần lõi","a"))
x.append(T(28,38,"embodied crossmodal perception","h","start")); [x.append(T(28,76+i*15,l,"a","start")) for i,l in enumerate(wrap(d["about"],70)[:2])] if False else None
# an example below Scripts: a chat, two chats inside it, and the loop it runs
line([(330,430),(330,585),(470,585)],K,w=4); line([(470,585),(560,585),(560,540),(690,540)],K,w=3.5); line([(545,585),(560,585),(560,632),(690,632)],K,w=3.5)
o.append(f'<circle cx="470" cy="585" r="34" fill="none" stroke="#E8746C" stroke-width="3.5"/><path d="M470,551A34,34 0 1 1 441,603" fill="none" stroke="#F5F5F2" stroke-width="3.5" stroke-linecap="round"/>')
s.append('<circle cx="441" cy="603" r="14" fill="url(#w)"/><rect x="433" y="595" width="16" height="16" rx="4" fill="#fff"/>'); stop(470,585,None,K,10); 
x.append(T(470,644,"Sửa bài đo đêm","m")+T(470,658,"round 3 · running the check","a")); 
for y,t,u,c in ((540,"Tìm chỗ sai số","done",K),(632,"Viết lại báo cáo","round 2","#F5F5F2")): stop(690,y,None,c,7); x.append(T(706,y-2,t,"m","start")+T(706,y+12,u,"a","start"))
save("sb","".join(o+s+x),bg="#161615")

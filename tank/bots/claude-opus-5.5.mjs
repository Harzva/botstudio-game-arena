const CS=80,GW=12,GH=8,DT=0.05,NS=16,TR=14;
let WR=new Float64Array(0),NW=0,AX=false,SB=new Float64Array(0);
function build(walls){
  if(WR.length<walls.length*4)WR=new Float64Array(walls.length*4);
  NW=0;
  for(const w of walls){if(!w.intact)continue;const j=NW*4;
    WR[j]=Math.min(w.x1,w.x2)-4;WR[j+1]=Math.min(w.y1,w.y2)-4;WR[j+2]=Math.max(w.x1,w.x2)+4;WR[j+3]=Math.max(w.y1,w.y2)+4;NW++;}
}
function nearest(x,y,dx,dy,e){
  let best=1e9;
  for(let i=0;i<NW;i++){const j=i*4,ax=WR[j]-e,ay=WR[j+1]-e,bx=WR[j+2]+e,by=WR[j+3]+e;let t0,t1,u0,u1;
    if(dx){const a=(ax-x)/dx,b=(bx-x)/dx;t0=a<b?a:b;t1=a<b?b:a}else{if(x<ax||x>bx)continue;t0=-1e9;t1=1e9}
    if(dy){const a=(ay-y)/dy,b=(by-y)/dy;u0=a<b?a:b;u1=a<b?b:a}else{if(y<ay||y>by)continue;u0=-1e9;u1=1e9}
    const en=t0>u0?t0:u0,ex=t1<u1?t1:u1;
    if(en<ex&&en>1e-6&&en<best){best=en;AX=t0>u0}}
  return best;
}
function wallHit(x,y){
  if(x<TR||y<TR||x>960-TR||y>640-TR)return true;
  for(let i=0;i<NW;i++){const j=i*4,dx=Math.max(WR[j]-x,0,x-WR[j+2]),dy=Math.max(WR[j+1]-y,0,y-WR[j+3]);if(dx*dx+dy*dy<TR*TR)return true}
  return false;
}
function trace(x,y,dx,dy,len,maxB,tg,sx,sy){
  let tr=0;
  for(let b=0;b<=maxB;b++){
    const t=nearest(x,y,dx,dy,3.5),seg=Math.min(t,len-tr);
    let bestS=1e9,res=-1;
    for(let k=0;k<tg.length;k++){const e=tg[k],s=Math.max(0,Math.min(seg,(e.x-x)*dx+(e.y-y)*dy)),px=x+dx*s-e.x,py=y+dy*s-e.y;
      if(px*px+py*py<289&&s<bestS){bestS=s;res=k}}
    const s2=Math.max(0,Math.min(seg,(sx-x)*dx+(sy-y)*dy)),qx=x+dx*s2-sx,qy=y+dy*s2-sy;
    if(qx*qx+qy*qy<361&&(b>0||tr+s2>50)&&s2<bestS)return{hit:-2,b:b};
    if(res>=0)return{hit:res,b:b};
    if(t>=len-tr)break;
    x+=dx*t;y+=dy*t;tr+=t;if(AX)dx=-dx;else dy=-dy;
  }
  return{hit:-1,b:0};
}
function nrm(a){while(a>Math.PI)a-=2*Math.PI;while(a<-Math.PI)a+=2*Math.PI;return a}
export function init(){}
export function decide(state){
  const me=state.self,walls=state.walls||[];build(walls);
  const en=(state.enemies||[]).filter(e=>e.alive!==false);
  const vb=new Uint8Array(GH*13),hb=new Uint8Array(9*GW);
  for(const w of walls){if(!w.intact)continue;
    if(Math.abs(w.x1-w.x2)<1){const c=Math.round(w.x1/CS),a=Math.floor(Math.min(w.y1,w.y2)/CS+0.01),b=Math.ceil(Math.max(w.y1,w.y2)/CS-0.01);
      if(c>=0&&c<=GW)for(let r=Math.max(0,a);r<Math.min(GH,b);r++)vb[r*13+c]=1}
    else{const r=Math.round(w.y1/CS),a=Math.floor(Math.min(w.x1,w.x2)/CS+0.01),b=Math.ceil(Math.max(w.x1,w.x2)/CS-0.01);
      if(r>=0&&r<=GH)for(let c=Math.max(0,a);c<Math.min(GW,b);c++)hb[r*GW+c]=1}}
  const cell=(x,y)=>Math.max(0,Math.min(GH-1,Math.floor(y/CS)))*GW+Math.max(0,Math.min(GW-1,Math.floor(x/CS)));
  const nbrs=(c)=>{const cx=c%GW,cy=(c/GW)|0;return[[cx>0&&!vb[cy*13+cx],c-1],[cx<GW-1&&!vb[cy*13+cx+1],c+1],[cy>0&&!hb[cy*GW+cx],c-GW],[cy<GH-1&&!hb[(cy+1)*GW+cx],c+GW]]};
  let tgt=null,td=1e9;for(const e of en){const d=Math.hypot(e.x-me.x,e.y-me.y);if(d<td){td=d;tgt=e}}
  let goal=tgt,mode='hunt';
  for(const p of(state.pickups||[])){const d=Math.hypot(p.x-me.x,p.y-me.y);if(d<220&&d<td*0.8){goal=p;mode='pickup';td=d}}
  const ca=Math.cos(me.angle),sa=Math.sin(me.angle);
  const cur=en.length?trace(me.x+ca*20,me.y+sa*20,ca,sa,900,3,en,me.x,me.y):{hit:-1,b:0};
  let shoot=cur.hit>=0,aimA=null,aimC=1e9;
  if(en.length){const angs=[];for(const e of en)angs.push(Math.atan2(e.y-me.y,e.x-me.x));for(let i=0;i<36;i++)angs.push(i*Math.PI/18);
    for(const a of angs){const c=Math.cos(a),s=Math.sin(a),r=trace(me.x+c*20,me.y+s*20,c,s,900,2,en,me.x,me.y);
      if(r.hit>=0){const cost=Math.abs(nrm(a-me.angle))+r.b*0.25;if(cost<aimC){aimC=cost;aimA=a}}}}
  let wx=me.x,wy=me.y;
  if(goal){const gc=cell(goal.x,goal.y),sc=cell(me.x,me.y);
    if(gc===sc){wx=goal.x;wy=goal.y}else{const dist=new Int16Array(GW*GH).fill(-1),q=[gc];dist[gc]=0;
      for(let qi=0;qi<q.length;qi++){const c=q[qi],d=dist[c]+1;for(const[o,n]of nbrs(c))if(o&&dist[n]<0){dist[n]=d;q.push(n)}}
      let bn=-1,bd=dist[sc]<0?999:dist[sc];
      for(const[o,n]of nbrs(sc))if(o&&dist[n]>=0&&dist[n]<bd){bd=dist[n];bn=n}
      if(bn>=0){wx=(bn%GW)*CS+40;wy=((bn/GW)|0)*CS+40}else{wx=goal.x;wy=goal.y}}}
  let dh,dm;
  const navA=Math.atan2(wy-me.y,wx-me.x),nd=nrm(navA-me.angle);
  if(aimA!==null&&mode!=='pickup'){dh=aimA;const df0=Math.abs(nrm(aimA-me.angle));dm=td>380&&df0<0.5?1:0}
  else{dh=navA;dm=Math.abs(nd)<0.7?1:0;if(mode==='hunt'&&td<90&&aimA===null)dm=0}
  const df=nrm(dh-me.angle);let dt=df>0.04?1:df<-0.04?-1:0;
  const bl=state.bullets||[];if(SB.length<bl.length*NS*2)SB=new Float64Array(bl.length*NS*2+64);
  let nAct=0;
  for(const b of bl){const sp=Math.hypot(b.vx,b.vy);if(sp<1)continue;
    if(Math.hypot(b.x-me.x,b.y-me.y)>sp*0.8+60)continue;
    const own=b.ownerId===me.id,ttl=b.ttlSec||10,age=b.ageSec||0;
    let x=b.x,y=b.y,dx=b.vx/sp,dy=b.vy/sp,bo=b.bounces||0,th=nearest(x,y,dx,dy,3.5),dead=false;const base=nAct*NS*2;
    for(let k=0;k<NS;k++){let need=sp*DT;
      while(!dead&&need>th){x+=dx*th;y+=dy*th;need-=th;if(AX)dx=-dx;else dy=-dy;if(++bo>8)dead=true;th=nearest(x,y,dx,dy,3.5)}
      if(!dead){x+=dx*need;y+=dy*need;th-=need}
      const tt=age+(k+1)*DT,safe=dead||tt>ttl||(own&&bo===0&&tt<0.18);
      SB[base+k*2]=safe?NaN:x;SB[base+k*2+1]=y}
    nAct++}
  let bm=dm,bt=dt,bs=-1e9,threat=false;
  if(nAct>0){
    for(const m of[1,0,-1])for(const t of[-1,0,1]){
      let x=me.x,y=me.y,a=me.angle,clr=1e9,hitK=-1,blk=0;
      for(let k=0;k<NS&&hitK<0;k++){a+=t*3.6*DT;const v=m>0?150:m<0?-100:0;
        const nx=x+Math.cos(a)*v*DT,ny=y+Math.sin(a)*v*DT;if(v&&wallHit(nx,ny))blk++;else{x=nx;y=ny}
        for(let i=0;i<nAct;i++){const bx=SB[i*NS*2+k*2];if(bx!==bx)continue;const d=Math.hypot(bx-x,SB[i*NS*2+k*2+1]-y)-17.5;
          if(d<clr)clr=d;if(d<3){hitK=k;break}}}
      if(clr<60)threat=true;
      let sc=hitK>=0?-1000+hitK*40:Math.min(clr,80);
      sc-=blk*2;if(m===dm)sc+=5;if(t===dt)sc+=5;
      if(sc>bs){bs=sc;bm=m;bt=t}}
  }
  const move=threat?bm:dm,turn=threat?bt:dt;
  const fire=shoot&&!(cur.hit===-2);
  return{move:move,turn:turn,fire:fire,shoot:fire};
}

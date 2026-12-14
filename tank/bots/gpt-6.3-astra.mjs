let run;

export function decide(state) {
  if (!run) run = init();
  return run(state);
}

function init() {
  const {sin,cos,atan2,abs,min,max,sqrt,floor,round,PI,imul}=Math;
  const H=12, N=96, TAU=2*PI, INF=1e9;
  const wrap=a=>a-TAU*floor((a+PI)/TAU);
  const clamp=(x,l,h)=>x<l?l:x>h?h:x;
  const cell=(x,y)=>clamp((y/80)|0,0,7)*12+clamp((x/80)|0,0,11);
  const bins=[],danger=[],edges=new Uint8Array(N);
  const dist=new Int16Array(N),first=new Int16Array(N),queue=new Int16Array(N);
  const offsets=[1,-1,12,-12],history=new Map();
  for(let i=0;i<N;i++)bins.push([]);
  for(let i=0;i<H;i++)danger.push([]);
  let signature=null,axis=0,bank=0,prevMove=0,prevTurn=0;
  const C=cos(.18),S=sin(.18);

  function add(x,y,X,Y) {
    const l=min(x,X)-4,r=max(x,X)+4,t=min(y,Y)-4,b=max(y,Y)+4;
    const w=[l,t,r,b];
    for(let j=max(0,floor((t-18)/80));j<=min(7,floor((b+18)/80));j++)
      for(let i=max(0,floor((l-18)/80));i<=min(11,floor((r+18)/80));i++)
        bins[j*12+i].push(w);
    if(x===X){
      const i=round(x/80);
      for(let j=max(0,floor(min(y,Y)/80));j<min(8,max(y,Y)/80);j++){
        if(i>0)edges[j*12+i-1]|=1;
        if(i<12)edges[j*12+i]|=2;
      }
    }else{
      const j=round(y/80);
      for(let i=max(0,floor(min(x,X)/80));i<min(12,max(x,X)/80);i++){
        if(j>0)edges[(j-1)*12+i]|=4;
        if(j<8)edges[j*12+i]|=8;
      }
    }
  }

  function build(walls,key) {
    signature=key;edges.fill(0);
    for(let i=0;i<N;i++)bins[i].length=0;
    for(let i=0;i<walls.length;i++){
      const w=walls[i];
      if(w.intact)add(w.x1,w.y1,w.x2,w.y2);
    }
    add(0,0,960,0);add(0,640,960,640);
    add(0,0,0,640);add(960,0,960,640);
  }

  function ray(x,y,u,v,limit) {
    const ix=1/(u||1e-12),iy=1/(v||1e-12);
    let d=0;axis=0;
    for(let k=0;k<22&&d<limit;k++){
      const c=cell(x+u*d,y+v*d),i=c%12,j=(c/12)|0;
      const ex=(((u>=0?i+1:i)*80)-x)*ix;
      const ey=(((v>=0?j+1:j)*80)-y)*iy;
      const end=min(limit,max(d+.01,min(ex,ey)+.001));
      let best=end,a=0;
      const ws=bins[c];
      for(let n=0;n<ws.length;n++){
        const w=ws[n];
        const p=(w[0]-3.5-x)*ix,q=(w[2]+3.5-x)*ix;
        const r=(w[1]-3.5-y)*iy,s=(w[3]+3.5-y)*iy;
        const A=min(p,q),B=min(r,s),h=max(A,B);
        if(h>=d-.002&&h<best&&h<=min(max(p,q),max(r,s))){
          best=h;a=A>B?1:2;
        }
      }
      if(a){axis=a;return max(0,best)}
      d=end;
    }
    return limit;
  }

  function forecast(b,s) {
    let x=b.x,y=b.y,u=b.vx/320,v=b.vy/320;
    if((x-s.x)**2+(y-s.y)**2>102400)return;
    let travel=0,k=0,bounces=b.bounces||0;
    const limit=min(H*16,320*(b.ttlSec??5));
    for(let n=0;n<9&&travel<limit&&k<H;n++){
      const len=ray(x,y,u,v,limit-travel),a=axis;
      while(k<H&&(k+1)*16<=travel+len+.001){
        const h=(k+1)*16-travel,X=x+h*u,Y=y+h*v,R=32+7.5*(k+1);
        if((b.ownerId!==s.id||bounces||(b.ageSec||0)+(k+1)*.05>=.18)
          &&(X-s.x)**2+(Y-s.y)**2<R*R)danger[k].push(X,Y);
        k++;
      }
      if(!a||++bounces>8)break;
      x+=u*len;y+=v*len;
      if(a===1)u=-u;else v=-v;
      x+=u*.02;y+=v*.02;travel+=len+.02;
    }
  }

  function shot(s,targets,angle) {
    let u=cos(angle),v=sin(angle),x=s.x,y=s.y,total=0,result=0;
    for(let n=0;n<3;n++){
      const len=ray(x,y,u,v,720-total),a=axis;
      if(!n&&len<29)return -1;
      if(n){
        const h=clamp((s.x-x)*u+(s.y-y)*v,0,len);
        if(total+h<300&&(x+h*u-s.x)**2+(y+h*v-s.y)**2<576)return -1;
      }
      for(let i=0;i<targets.length;i++){
        const e=targets[i],t=clamp((total+(e.x-x)*u+(e.y-y)*v-20)/320,0,.65);
        const dx=e.x+e.vx*t-x,dy=e.y+e.vy*t-y;
        const h=dx*u+dy*v,miss=abs(dx*v-dy*u);
        if(h>0&&h<=len&&miss<16)
          result=max(result,180-32*n-.13*(total+h)-2*miss);
      }
      if(!a||total+len>=720)break;
      x+=u*len;y+=v*len;
      if(a===1)u=-u;else v=-v;
      x+=u*.02;y+=v*.02;total+=len+.02;
    }
    return result;
  }

  return function tick(state) {
    const s=state.self,walls=state.walls,rage=!!state.rampage?.active;
    let key=17;
    for(let i=0;i<walls.length;i++){
      const w=walls[i];
      if(w.intact)key=(imul(key,31)+(w.id|0)+w.x1*7+w.y1*13+w.x2*17+w.y2*23)|0;
    }
    if(key!==signature||state.tick===0)build(walls,key);
    if(!state.tick){history.clear();bank=s.angle;prevMove=prevTurn=0}
    for(let i=0;i<H;i++)danger[i].length=0;
    for(let i=0;i<state.bullets.length;i++)forecast(state.bullets[i],s);

    const root=cell(s.x,s.y);
    let head=0,tail=1;
    dist.fill(-1);dist[root]=0;first[root]=root;queue[0]=root;
    while(head<tail){
      const c=queue[head++],mask=edges[c];
      for(let i=0;i<4;i++){
        if(mask&(1<<i))continue;
        const q=c+offsets[i];
        if(dist[q]!==-1)continue;
        dist[q]=dist[c]+1;first[q]=c===root?q:first[c];queue[tail++]=q;
      }
    }

    const targets=[];
    let goal=null,cost=INF,nearest=INF,aim=s.angle,bestAim=0;
    for(let i=0;i<state.enemies.length;i++){
      const e=state.enemies[i];
      if(!e.alive)continue;
      let p=history.get(e.id);
      if(!p){p={x:e.x,y:e.y,vx:0,vy:0};history.set(e.id,p)}
      p.vx=.65*p.vx+.35*clamp((e.x-p.x)*60,-150,150);
      p.vy=.65*p.vy+.35*clamp((e.y-p.y)*60,-150,150);
      p.x=e.x;p.y=e.y;targets.push(p);
      const d=sqrt((e.x-s.x)**2+(e.y-s.y)**2),c=dist[cell(e.x,e.y)];
      nearest=min(nearest,d);
      if(c>=0&&c*80+d*.25<cost){cost=c*80+d*.25;goal=e}
    }
    for(let i=0;i<state.pickups.length;i++){
      const p=state.pickups[i],c=dist[cell(p.x,p.y)];
      const v=c*80-(p.kind==='shield'&&!s.shieldCharges?190:65);
      if(c>=0&&v<cost&&(!rage||c<=2)){cost=v;goal=p}
    }

    let current=0;
    if(targets.length){
      current=shot(s,targets,s.angle);
      bestAim=max(0,current);
      for(let i=-4;i<targets.length;i++){
        let a;
        if(i===-4)a=bank;
        else if(i<0)a=wrap((state.tick*3+i)*2.39996323);
        else{
          const p=targets[i],dx=p.x-s.x,dy=p.y-s.y;
          const t=min(.65,sqrt(dx*dx+dy*dy)/320);
          a=atan2(dy+p.vy*t,dx+p.vx*t);
        }
        const score=shot(s,targets,a)-18*abs(wrap(a-s.angle));
        if(score>bestAim){bestAim=score;aim=a}
      }
      if(bestAim>0)bank=aim;
    }

    let gx=s.x,gy=s.y;
    if(goal){
      const c=cell(goal.x,goal.y),q=first[c];
      gx=c===root?goal.x:q%12*80+40;
      gy=c===root?goal.y:((q/12)|0)*80+40;
    }
    const combat=bestAim>0;
    if(!combat&&goal)aim=atan2(gy-s.y,gx-s.x);
    const U=cos(s.angle),V=sin(s.angle),delta=wrap(aim-s.angle);
    let best=-INF,move=0,turn=0;
    for(let t=-1;t<=1;t++)for(let m=-1;m<=1;m++){
      let x=s.x,y=s.y,u=U,v=V,score=0,clear=INF,hit=false;
      const speed=m===1?7.5:m===-1?-5:0;
      const steps=t&&delta*t>0?clamp(round(abs(delta)/.18),1,H):t?3:0;
      for(let k=0;k<H;k++){
        if(k<steps){const z=u*C-v*S*t;v=v*C+u*S*t;u=z}
        if(m){
          x+=u*speed;y+=v*speed;
          const ws=bins[cell(x,y)];
          for(let i=0;i<ws.length;i++){
            const w=ws[i],dx=x-clamp(x,w[0],w[2]),dy=y-clamp(y,w[1],w[3]);
            const d=dx*dx+dy*dy;
            if(d<196&&d>.001){
              const z=14/sqrt(d)-1;x+=dx*z;y+=dy*z;score-=1.2;
            }
          }
        }
        const ds=danger[k];
        for(let j=0;j<ds.length;j+=2){
          const d=(x-ds[j])**2+(y-ds[j+1])**2;
          if(d<clear)clear=d;
          if(d<441&&!hit){score-=(s.shieldCharges?350:3500)*(1-k*.045);hit=true}
          if(d<1225)score-=(1225-d)*.016*(1-k*.04);
        }
      }
      score-=sqrt((x-gx)**2+(y-gy)**2)*(combat?.15:.72);
      score-=abs(wrap(delta-t*.18*steps))*(combat?48:19);
      score-=abs(wrap(delta-t*.06))*(combat?75:16);
      score+=min(45,sqrt(clear))*.7+(m===prevMove?2:0)+(t===prevTurn?.5:0);
      if(combat&&nearest<105&&m===-1)score+=15;
      if(rage&&m)score+=4;
      if(score>best){best=score;move=m;turn=t}
    }
    prevMove=move;prevTurn=turn;
    let shoot=s.fireCooldownSec<=.001&&s.ammoActive<(rage?40:5)&&current>0;
    if(shoot&&turn&&shot(s,targets,s.angle+turn*.06)<0)shoot=false;
    return {move,turn,shoot};
  };
}

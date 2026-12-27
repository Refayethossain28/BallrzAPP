// ----------------------------------------------------------------------------
//  Procedural street canyon for the city circuits.
//  Every building is real geometry (walls, sills, cornices, fire escapes,
//  shopfronts, awnings, rooftop plant, neon) merged into a handful of meshes
//  per track chunk, so detail costs triangles rather than draw calls.
//  Footprints are tested against the whole circuit: nothing can sit on the road.
// ----------------------------------------------------------------------------
import * as THREE from 'three';
const REFLECT_LAYER = 1;   // must match fx.js

const mul=a=>()=>{ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a); t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; };

// styles: wall colour, trim, glass proportion; tint list varies each building
const DISTRICT={
  nyc:    { styles:['brick','loft','stone','glass'], tint:[0xb06a50,0x8f5a46,0xc2a58a,0x9a9a9c,0x7c6a60], floors:[7,17], escapes:0.75, tanks:true, neon:0.95,
            v:['HOTEL','PIZZA','DINER','JAZZ','ARCADE','MOTEL','NOODLES','LIQUOR'], h:['DELI','OPEN 24H','CINEMA','RECORDS','GARAGE','BAGELS','COCKTAILS','TATTOO','LAUNDRY','PAWN','STEAK HOUSE','THEATRE','NEWS','COFFEE','BOOKS','PARKING'] },
  london: { styles:['stone','brick','stone','glass'], tint:[0xd6c9b0,0xb59a78,0xa8705a,0xc9c2b6], floors:[5,10], escapes:0, neon:0.7,
            v:['THEATRE','HOTEL','CASINO','PUB','BAR','CINEMA','KEBAB','CLUB'], h:['FISH & CHIPS','TEA ROOMS','THE RED LION','UNDERGROUND','TICKETS','BUREAU','CURRY HOUSE','BOOKSHOP','TAILOR','OFF LICENCE','COFFEE','MUSICALS','THE CROWN','PIE & ALE','NEWSAGENT','SOUVENIRS'] },
  mayfair:{ styles:['stone','brick','stone','brick'], tint:[0xe6dcc6,0xdccfb6,0xa8644c,0xc8a98a], floors:[4,8], escapes:0, neon:0.45,
            v:['CASINO','CLUB','HOTEL','BAR','GALLERY','SPA','GRILL','LOUNGE'], h:['FINE ART','JEWELLER','SAVILE TAILOR','CHAMPAGNE BAR','COUTURE','CIGARS','AUCTIONS','PERFUMERY','WATCHES','BRASSERIE','ANTIQUES','SHOEMAKER','WINE CELLAR','PRIVATE BANK','PATISSERIE','FLORIST'] },
  tooting:{ styles:['brick','brick','stone','brick'], tint:[0xa8604a,0x9c5a40,0xc7a57e,0x8c4f3c,0xb98c68], floors:[3,5], escapes:0, neon:0.8,
            v:['CURRY','DOSA','KEBAB','BINGO','SWEETS','GRILL','PUB','CHAI'], h:['LAHORE KARAHI','DOSA HOUSE','PIE & MASH','HALAL BUTCHER','FRUIT & VEG','CHICKEN PALACE','SAREE CENTRE','OFF LICENCE','CAFF','BARBERS','PHARMACY','PHONES','THE CASTLE','MARKET','SWEET CENTRE','LAUNDERETTE'] },
  dubai:  { styles:['glass','stone','glass','glass'], tint:[0xdfe6ee,0xd9c39a,0xc4d2de,0xe6d8b8], floors:[10,24], escapes:0, neon:0.75,
            v:['HOTEL','GOLD','MARINA','LOUNGE','CAFE','SPICE','SOUK','CLUB'], h:['GOLD SOUK','SHISHA CAFE','PERFUMES','MALL','VALET','SHAWARMA','DATES & SWEETS','YACHT CLUB','ROOFTOP BAR','CARPETS','ESPRESSO','SKY LOUNGE','DIAMONDS','ARCADE','JUICE BAR','OPEN 24H'] },
};
export const hasStreet=l=>!!DISTRICT[l];
const NEON=['#ff3b6b','#2ce6ff','#ffb42c','#b45cff','#3dffa2','#ff6a2c','#4d8dff','#ff4fd8'];

// ---- textures ----------------------------------------------------------------
const cache={};
function canvas(w,h){ const c=document.createElement('canvas'); c.width=w; c.height=h; return [c,c.getContext('2d')]; }
function normalFrom(cv,k){
  const w=cv.width,h=cv.height,s=cv.getContext('2d').getImageData(0,0,w,h).data,[o,x]=canvas(w,h),im=x.createImageData(w,h),d=im.data;
  const H=(i,j)=>s[(((j+h)%h)*w+((i+w)%w))*4];
  for (let j=0;j<h;j++) for (let i=0;i<w;i++){ const nx=(H(i-1,j)-H(i+1,j))*k/255, ny=(H(i,j+1)-H(i,j-1))*k/255, l=1/Math.hypot(nx,ny,1), p=(j*w+i)*4;
    d[p]=(nx*l*.5+.5)*255; d[p+1]=(ny*l*.5+.5)*255; d[p+2]=(l*.5+.5)*255; d[p+3]=255; }
  x.putImageData(im,0,0); return o;
}
const tex=(cv,srgb,an)=>{ const t=new THREE.CanvasTexture(cv); t.wrapS=t.wrapT=THREE.RepeatWrapping; if (srgb) t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=an||4; return t; };

// one tile = 4 bays x 4 floors; colour, height->normal, roughness and lit windows are drawn together
function facade(style,an){
  if (cache[style]) return cache[style];
  const S=512,B=S/4,R=mul(style.length*977+style.charCodeAt(0)); const [c,x]=canvas(S,S),[hc,hx]=canvas(S,S),[rc,rx]=canvas(S,S),[ec,ex]=canvas(S,S);
  const g=v=>`rgb(${v|0},${v|0},${v|0})`;
  x.fillStyle=style==='glass'?'#3a4654':'#d9d4cc'; x.fillRect(0,0,S,S); hx.fillStyle=g(150); hx.fillRect(0,0,S,S); rx.fillStyle=g(225); rx.fillRect(0,0,S,S); ex.fillStyle='#000'; ex.fillRect(0,0,S,S);
  if (style==='brick'||style==='loft'){
    for (let r=0;r<64;r++) for (let k=-1;k<17;k++){ const v=165+R()*70, ox=(r%2)*15, X=k*30.1+ox, Y=r*8; x.fillStyle=`rgb(${v},${v*.93},${v*.88})`; x.fillRect(X+.8,Y+.8,28.4,6.4); hx.fillStyle=g(150+R()*28); hx.fillRect(X+1.2,Y+1.2,27.6,5.6); }
  } else if (style==='stone'){
    for (let r=0;r<16;r++) for (let k=-1;k<9;k++){ const v=205+R()*36, X=k*64+(r%2)*32, Y=r*32; x.fillStyle=`rgb(${v},${v*.985},${v*.95})`; x.fillRect(X+1,Y+1,62,30); hx.fillStyle=g(160+R()*12); hx.fillRect(X+1.5,Y+1.5,61,29); }
  }
  for (let i=0;i<260;i++){ const X=R()*S,Y=R()*S; x.fillStyle=`rgba(20,16,14,${R()*.10})`; x.fillRect(X,Y,1+R()*4,10+R()*70); }        // soot streaks
  for (let f=0;f<4;f++) for (let b=0;b<4;b++){
    const gl=style==='glass', lo=style==='loft', mx=gl?4:lo?12:32, mt=gl?10:lo?14:24, X=b*B+mx, Y=f*B+mt, w=B-mx*2, h=B-mt-(gl?6:lo?14:26);
    if (!gl){ x.fillStyle=lo?'#2b2f33':'#efe9dd'; x.fillRect(X-6,Y-6,w+12,h+12); hx.fillStyle=g(lo?190:225); hx.fillRect(X-6,Y-6,w+12,h+12);
      x.fillStyle=lo?'#23262a':'#fbf6ea'; x.fillRect(X-10,Y+h+4,w+20,8); hx.fillStyle=g(250); hx.fillRect(X-10,Y+h+4,w+20,8); }
    const gr=x.createLinearGradient(X,Y,X+w*.4,Y+h); gr.addColorStop(0,'#33404f'); gr.addColorStop(.5,'#161c25'); gr.addColorStop(1,'#0c1016'); x.fillStyle=gr; x.fillRect(X,Y,w,h);
    hx.fillStyle=g(60); hx.fillRect(X,Y,w,h); rx.fillStyle=g(gl?22:34); rx.fillRect(X,Y,w,h);
    if (R()<(gl?.42:.46)){                                                                                       // an occupied room
      const warm=R()<.74, L=.35+R()*.65, col=warm?[255,196+R()*24,122+R()*40]:[176,208,255], eg=ex.createLinearGradient(0,Y,0,Y+h);
      const C=k=>`rgb(${col.map(v=>v*L*k|0)})`; eg.addColorStop(0,C(1)); eg.addColorStop(1,C(.42)); ex.fillStyle=eg; ex.fillRect(X,Y,w,h);
      if (R()<.55){ ex.fillStyle=C(.28); const cw=w*(.14+R()*.2); ex.fillRect(X,Y,cw,h); ex.fillRect(X+w-cw,Y,cw,h); }          // curtains
      if (R()<.4){ ex.fillStyle='rgba(0,0,0,.72)'; ex.fillRect(X,Y,w,h*(.15+R()*.4)); }                                      // half-drawn blind
      if (R()<.35){ ex.fillStyle='rgba(0,0,0,.6)'; const px=X+w*(.3+R()*.3); ex.beginPath(); ex.arc(px,Y+h*.52,5,0,7); ex.fill(); ex.fillRect(px-8,Y+h*.58,16,h*.42); }
    }
    const bar=(a,b2,cw,ch)=>{ const cc=gl?'#76828e':lo?'#1d2023':'#efe9dd'; x.fillStyle=cc; x.fillRect(a,b2,cw,ch); hx.fillStyle=g(175); hx.fillRect(a,b2,cw,ch); rx.fillStyle=g(120); rx.fillRect(a,b2,cw,ch); ex.fillStyle='#000'; ex.fillRect(a,b2,cw,ch); };
    if (lo){ for (let k=1;k<4;k++) bar(X+w*k/4-1.5,Y,3,h); for (let k=1;k<4;k++) bar(X,Y+h*k/4-1.5,w,3); }
    else if (gl){ bar(X+w/2-1.5,Y,3,h); bar(X-4,Y-6,w+8,6); }
    else { bar(X,Y+h*.48,w,5); bar(X+w/2-1.5,Y,3,h); }
  }
  return cache[style]={map:tex(c,true,an),normalMap:tex(normalFrom(hc,3.2),false,an),roughnessMap:tex(rc,false,an),emissiveMap:tex(ec,true,an)};
}
// lit shop interiors: 4 variants side by side
function shopTex(an){
  if (cache.shop) return cache.shop; const [c,x]=canvas(1024,256),R=mul(4242);
  for (let s=0;s<4;s++){ const X=s*256, pal=[['#ffdca0','#b8742c'],['#dff2ff','#5d8fb8'],['#ffd0b8','#a83c3c'],['#e8ffd8','#5a9a4c']][s], g=x.createLinearGradient(0,0,0,256); g.addColorStop(0,pal[0]); g.addColorStop(.55,pal[1]); g.addColorStop(1,'#1c130c'); x.fillStyle=g; x.fillRect(X,0,256,256);
    for (let r=0;r<3;r++){ const y=88+r*48; x.fillStyle='rgba(30,18,10,.75)'; x.fillRect(X+8,y,240,5); for (let i=X+12;i<X+240;){ const w=6+R()*14,h=12+R()*26; x.fillStyle=`hsl(${R()*360|0},${40+R()*45|0}%,${32+R()*38|0}%)`; x.fillRect(i,y-h,w,h); i+=w+2+R()*4; } }
    x.fillStyle='rgba(255,255,240,.95)'; for (let i=0;i<4;i++) x.fillRect(X+22+i*60,14,34,5);
    if (R()<.8){ x.fillStyle='rgba(16,10,8,.9)'; const px=X+60+R()*130; x.beginPath(); x.arc(px,142,13,0,7); x.fill(); x.fillRect(px-19,156,38,100); }
    x.fillStyle='#15171a'; for (const k of [0,84,168,252]) x.fillRect(X+k,0,5,256); x.fillRect(X,0,256,6); x.fillRect(X,222,256,34); }
  return cache.shop=tex(c,true,an);
}
// sign atlas (1024²): 8 blade signs on top (128x512), 16 fascias below (512x64)
function signTex(key,D,an){
  if (cache['s'+key]) return cache['s'+key]; const [c,x]=canvas(1024,1024),R=mul(key.length*71+3);
  x.fillStyle='#000'; x.fillRect(0,0,1024,1024); x.textAlign='center'; x.textBaseline='middle'; x.lineJoin='round';
  const tube=(fn,col,w)=>{ x.shadowColor=col; x.shadowBlur=16; x.strokeStyle=col; x.lineWidth=w; fn(); fn(); x.shadowBlur=3; x.strokeStyle='#fff'; x.globalAlpha=.8; x.lineWidth=w*.34; fn(); x.globalAlpha=1; x.shadowBlur=0; };
  D.v.forEach((t,i)=>{ const X=i*128,col=NEON[i%8],c2=NEON[(i+3)%8]; x.save(); x.beginPath(); x.rect(X,0,128,512); x.clip(); x.fillStyle='#07070d'; x.fillRect(X,0,128,512);
    if (i%3===2){ const g=x.createLinearGradient(0,0,0,512); g.addColorStop(0,col); g.addColorStop(1,c2); x.fillStyle=g; x.globalAlpha=.55; x.fillRect(X+10,10,108,492); x.globalAlpha=1; }
    tube(()=>x.strokeRect(X+12,12,104,488),c2,4); const st=Math.min(74,460/t.length); x.font=`900 ${st*.86|0}px Arial`;
    [...t].forEach((ch,k)=>tube(()=>x.strokeText(ch,X+64,256+(k-(t.length-1)/2)*st),i%3===2?'#fff6e0':col,5)); x.restore(); });
  D.h.forEach((t,i)=>{ const X=(i%2)*512,Y=512+(i>>1)*64,col=NEON[(i*3+1)%8]; x.save(); x.beginPath(); x.rect(X,Y,512,64); x.clip(); let fs=44; x.font=`900 ${fs}px Arial`; while (x.measureText(t).width>450) x.font=`900 ${--fs}px Arial`;
    if (i%3===0){ x.fillStyle='#07070d'; x.fillRect(X,Y,512,64); tube(()=>x.strokeText(t,X+256,Y+34),col,4); }
    else { x.fillStyle=`hsl(${(i*67)%360},58%,${i%3===1?24:34}%)`; x.fillRect(X,Y,512,64); x.fillStyle='rgba(255,255,255,.25)'; x.fillRect(X,Y,512,3); x.fillStyle=i%2?'#fff4d6':'#ffe08a'; x.fillText(t,X+256,Y+34); } x.restore(); });
  return cache['s'+key]=tex(c,true,an);
}
function paving(an){
  if (cache.pave) return cache.pave; const S=512,[c,x]=canvas(S,S),[h,hx]=canvas(S,S),R=mul(77); x.fillStyle='#4c4d50'; x.fillRect(0,0,S,S); hx.fillStyle='#404040'; hx.fillRect(0,0,S,S);
  for (let r=0;r<8;r++) for (let k=-1;k<5;k++){ const v=126+R()*34,X=k*128+(r%2)*64,Y=r*64; x.fillStyle=`rgb(${v},${v},${v*1.01})`; x.fillRect(X+2,Y+2,124,60); const e=165+R()*22|0; hx.fillStyle=`rgb(${e},${e},${e})`; hx.fillRect(X+3,Y+3,122,58); }
  for (let i=0;i<5000;i++){ const v=R()<.5?40:200; x.fillStyle=`rgba(${v},${v},${v},.16)`; x.fillRect(R()*S,R()*S,2,2); }
  for (let i=0;i<60;i++){ x.fillStyle='rgba(18,18,20,.35)'; x.beginPath(); x.arc(R()*S,R()*S,1.5+R()*4,0,7); x.fill(); }
  return cache.pave={map:tex(c,true,an),normalMap:tex(normalFrom(h,2.4),false,an)};
}

// ---- merged geometry builder in a street-aligned frame ----------------------------
class Geo {
  constructor(){ this.p=[]; this.n=[]; this.u=[]; this.c=[]; }
  get size(){ return this.p.length; }
  // quad from centre + half axes; a = the "text right" axis for the face normal, b = up
  quad(o,a,b,n,uv,col){
    const P=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([s,t])=>[o.x+a.x*s+b.x*t,o.y+a.y*s+b.y*t,o.z+a.z*s+b.z*t]);
    const cx=a.y*b.z-a.z*b.y, cy=a.z*b.x-a.x*b.z, cz=a.x*b.y-a.y*b.x, idx=(cx*n.x+cy*n.y+cz*n.z)>0?[0,1,2,0,2,3]:[0,2,1,0,3,2];
    const T=[[uv[0],uv[1]],[uv[2],uv[1]],[uv[2],uv[3]],[uv[0],uv[3]]];
    for (const i of idx){ this.p.push(...P[i]); this.n.push(n.x,n.y,n.z); this.u.push(...T[i]); this.c.push(col.r,col.g,col.b); }
  }
  mesh(mat,{shadow,reflect=true}={}){
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(this.p,3)); g.setAttribute('normal',new THREE.Float32BufferAttribute(this.n,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(this.u,2)); g.setAttribute('color',new THREE.Float32BufferAttribute(this.c,3)); g.computeBoundingSphere();
    const m=new THREE.Mesh(g,mat); m.userData.noShadow=!shadow; m.castShadow=!!shadow; m.receiveShadow=!!shadow; if (reflect) m.layers.enable(REFLECT_LAYER); m.matrixAutoUpdate=false; return m;
  }
}
const V=(x,y,z)=>new THREE.Vector3(x,y,z), W1=new THREE.Color(1,1,1), Cc=(h,k=1)=>new THREE.Color(h).multiplyScalar(k);

export function buildStreet(o){
  const {frames,DIV,trackLen,edge,district,mobile,night,sunset,rain,blocked,blockedStand,envTex,fx,an,seed}=o, D=DISTRICT[district], R=mul(seed*7919+5);
  const group=new THREE.Group(), lamps=[], NC=14, chunk=()=>({wall:{},trim:new Geo(),shop:new Geo(),sign:new Geo(),glow:new Geo()}), CH=Array.from({length:NC},chunk);
  const UPV=V(0,1,0), FRONT=edge+10.5, sample=[]; for (let i=0;i<DIV;i+=3) sample.push(frames[i].pos);
  const clear=(x,z,r)=>{ const r2=r*r; for (const p of sample){ const dx=p.x-x,dz=p.z-z; if (dx*dx+dz*dz<r2) return false; } return true; };
  const fi=s=>((Math.floor(s/trackLen*DIV)%DIV)+DIV)%DIV;

  // a local frame at track index i: T along the street, O away from the road, origin at lateral 0
  const local=(i,side)=>{ const f=frames[i], T=V(f.tan.x,0,f.tan.z).normalize(), Rr=V(f.flatRight.x,0,f.flatRight.z).normalize(), O=Rr.multiplyScalar(side), y0=f.pos.y+f.right.y*side*edge-0.12;
    const at=(t,y,q)=>V(f.pos.x+T.x*t+O.x*q, y0+y, f.pos.z+T.z*t+O.z*q);
    const box=(G,t,y,q,w,h,d,col,faces='FUDLR')=>{ const hx=T.clone().multiplyScalar(w/2),hy=V(0,h/2,0),hz=O.clone().multiplyScalar(d/2),c=at(t,y,q),nF=O.clone().negate(),U=[0,0,1,1];
      if (faces.includes('F')) G.quad(c.clone().sub(hz),hx,hy,nF,U,col); if (faces.includes('B')) G.quad(c.clone().add(hz),hx,hy,O,U,col);
      if (faces.includes('U')) G.quad(c.clone().add(hy),hx,hz,UPV,U,col); if (faces.includes('D')) G.quad(c.clone().sub(hy),hx,hz,V(0,-1,0),U,col);
      if (faces.includes('L')) G.quad(c.clone().sub(hx),hz,hy,T.clone().negate(),U,col); if (faces.includes('R')) G.quad(c.clone().add(hx),hz,hy,T,U,col); };
    // a face quad whose texture always reads left-to-right for someone looking at it
    const face=(G,t,y,q,w,h,n,uv,col)=>{ const a=new THREE.Vector3().crossVectors(UPV,n).multiplyScalar(w/2); G.quad(at(t,y,q),a,V(0,h/2,0),n,uv,col); };
    return {f,T,O,at,box,face,y0}; };
  const vUV=k=>[k/8+.004,.504,(k+1)/8-.004,.996], hUV=k=>[(k%2)*.5+.002,.5-((k>>1)+1)/16+.002,(k%2)*.5+.498,.5-(k>>1)/16-.002];

  // ---- buildings ----
  const FH=4.7, BW=4.3; let nB=0;
  for (const side of [-1,1]) for (let s=6;s<trackLen-4;){
    const bays=3+(R()*3|0), w=bays*BW, i=fi(s+w/2), ci=Math.min(NC-1,Math.floor(i/DIV*NC)), C=CH[ci]; s+=w+.25;
    if (blocked(i,side)||blockedStand(i,side)) continue;
    const L=local(i,side); let depth=15,q=FRONT,ok=false;
    for (const [dq,dd] of [[0,15],[0,8],[5,9]]){ q=FRONT+dq; depth=dd; ok=[[-w/2,0],[w/2,0],[-w/2,dd],[w/2,dd],[0,dd],[0,0]].every(([t,z])=>{ const p=L.at(t,0,q+z); return clear(p.x,p.z,edge+(z?6:5.5)); }); if (ok) break; }
    if (!ok) continue; nB++;
    const style=D.styles[R()*D.styles.length|0], floors=D.floors[0]+Math.floor(Math.pow(R(),1.6)*(D.floors[1]-D.floors[0]+1)), tint=Cc(D.tint[R()*D.tint.length|0]), G0=6, h=floors*FH, top=G0+h;
    if (style==='glass') tint.lerp(W1,.55);
    const W=C.wall[style]||(C.wall[style]=new Geo()), uo=(R()*4|0)/4, vo=(R()*4|0)/4, nF=L.O.clone().negate(), dU=Math.max(1,Math.round(depth/BW))/4;
    L.face(W,0,G0+h/2,q,w,h,nF,[uo,vo,uo+bays/4,vo+floors/4],tint);
    L.face(W,-w/2,G0+h/2,q+depth/2,depth,h,L.T.clone().negate(),[uo,vo,uo+dU,vo+floors/4],tint); L.face(W,w/2,G0+h/2,q+depth/2,depth,h,L.T,[uo,vo,uo+dU,vo+floors/4],tint);
    const dark=Cc(0x17191c), trim=style==='glass'?Cc(0x59636e):style==='loft'?Cc(0x3a3d41):tint.clone().lerp(W1,.45), X=C.trim;
    L.box(X,0,top+.05,q+depth/2,w,.1,depth,dark,'U');                                                             // roof
    L.box(X,0,G0/2,q+depth/2+.6,w,G0,depth-1.2,dark,'FLR');                                                        // ground-floor shell
    L.box(X,0,top+.5,q-.25,w+.3,1.3,.9,trim); L.box(X,0,top-.75,q-.12,w,.5,.45,trim); L.box(X,0,G0+.1,q-.3,w,.55,.75,trim);     // cornice + string courses
    if (style!=='glass'){ for (const e of [-1,1]) L.box(X,e*(w/2-.35),G0+h/2,q-.12,.7,h,.3,trim,'FLR');
      if (style==='stone') for (let k=0;k<w/1.1;k++) L.box(X,-w/2+.55+k*1.1,top-.25,q-.4,.45,.5,.5,trim,'FDLR');        // dentils
      for (let f=0;f<Math.min(floors,mobile?3:5);f++) for (let b=0;b<bays;b++) L.box(X,-w/2+(b+.5)*BW,G0+f*FH+.72,q-.2,style==='loft'?3.7:2.9,.22,.5,trim); }
    // shopfront: lit interior behind mullions, fascia sign, often an awning
    const units=Math.max(1,Math.round(w/8.6)), uw=w/units;
    for (let u=0;u<units;u++){ const t=-w/2+(u+.5)*uw, v=R()*4|0, k=R()*16|0;
      L.face(C.shop,t,2.35,q+.35,uw-.9,4.1,nF,[v/4+.01,.02,v/4+.24,.98],Cc(0xffffff,.75+R()*.5));
      L.box(X,t-uw/2+.2,2.7,q-.02,.55,5.4,.75,trim,'FLR'); L.box(X,t+uw/2-.2,2.7,q-.02,.55,5.4,.75,trim,'FLR'); L.box(X,t,.3,q+.1,uw-.8,.6,.5,dark,'FU');
      L.box(X,t,5.25,q-.1,uw-.3,1.45,.6,dark); L.face(C.sign,t,5.25,q-.43,uw-.7,1.15,nF,hUV(k),Cc(0xffffff,R()<.9?1:.12));
      if (R()<.4){ const ac=Cc([0x9c2b26,0x1f5a3c,0x24406e,0x7a5a1c][R()*4|0]), n=V(0,.8,0).addScaledVector(nF,.6).normalize(), a=L.T.clone().multiplyScalar(uw/2-.5), b=O2(L,.62,1.05);
        for (let z=0;z<6;z++) X.quad(L.at(t+(z-2.5)*(uw-1)/6,4.05,q-1.35),L.T.clone().multiplyScalar((uw-1)/12),b,n,[0,0,1,1],z%2?ac:Cc(0xd8d2c4)); } }
    // fire escape: platforms, rails and stairs
    if (style!=='glass' && R()<D.escapes){ const m=Cc(0x202327), ew=5.6, et=(R()-.5)*(w-ew-1), n=Math.min(floors-1,mobile?5:8);
      for (let f=1;f<=n;f++){ const y=G0+f*FH; L.box(X,et,y,q-.95,ew,.14,1.7,m); for (const yy of [.55,1.15]) L.box(X,et,y+yy,q-1.78,ew,.08,.08,m,'FU'); 
        for (let k=0;k<=6;k++) L.box(X,et-ew/2+k*ew/6,y+.6,q-1.78,.07,1.2,.07,m,'FL'); for (const e of [-1,1]) L.box(X,et+e*ew/2,y+1.15,q-.95,.08,.08,1.7,m,'UL');
        if (f<n){ const d=f%2?1:-1; for (const z of [q-1.5,q-.9]){ const a=L.T.clone().multiplyScalar(d*2.1).add(V(0,FH/2,0)), b=V(0,.13,0); X.quad(L.at(et,y+FH/2,z),a,b,nF,[0,0,1,1],m); }
          for (let k=1;k<8;k++) L.box(X,et-d*2.1+d*4.2*k/8,y+FH*k/8,q-1.2,.5,.06,.6,m,'FU'); } } }
    // rooftop plant
    if (D.tanks && R()<.45){ const t=(R()-.5)*(w-5); for (const a of [-1,1]) for (const b of [-1,1]) L.box(X,t+a*1.3,top+1.6,q+6+b*1.3,.2,3.2,.2,dark,'FLR'); L.box(X,t,top+5,q+6,3.6,3.8,3.6,Cc(0x5a4230)); L.box(X,t,top+7.2,q+6,2.4,.8,2.4,Cc(0x33302c)); }
    else if (R()<.6) L.box(X,(R()-.5)*(w-4),top+1,q+5,3.4,2,2.6,Cc(0x6a7076));
    if (floors>9 && R()<.6){ L.box(X,0,top+5,q+4,.16,9,.16,dark,'FLR'); L.box(C.glow,0,top+9.6,q+4,.4,.4,.4,Cc(0xff2211,2.2)); }
    if (R()<.5) L.box(X,(R()-.5)*(w-2),G0+FH*(1+(R()*3|0))+1.5,q-.35,1.3,.9,.8,Cc(0x8a8f94));                             // window A/C
    // blade signs and wall neon
    if (R()<D.neon){ const k=R()*8|0, hh=Math.min(h*.8,8+R()*5), ww=hh*.25, t=(R()<.5?-1:1)*(w/2-1.1), y=G0+1.4+hh/2, on=Cc(0xffffff,1.05+R()*.4), out=q-.7-ww/2;
      L.box(X,t,y,out,.42,hh+.3,ww+.3,dark); L.box(X,t,y+hh*.32,q-.4,.12,.12,.9,dark,'UFLR'); L.box(X,t,y-hh*.32,q-.4,.12,.12,.9,dark,'UFLR');
      for (const e of [-1,1]) L.face(C.sign,t+e*.23,y,out,ww,hh,L.T.clone().multiplyScalar(e),vUV(k),on);
      if (R()<.55) lamps.push({pos:L.at(t,y,out-1),color:new THREE.Color(NEON[k%8]),power:.55}); }
    if (R()<D.neon*.45 && floors>4){ const k=(R()*6|0)*3%16, ww=Math.min(w-2,9), y=G0+FH*(2+(R()*2|0))+2.2; L.box(X,0,y,q-.32,ww+.3,ww/8+.3,.3,dark); L.face(C.sign,0,y,q-.5,ww,ww/8,nF,hUV(k),Cc(0xffffff,1.3)); }
    // LED edge strips on the glass towers
    if (style==='glass' && R()<.7){ const col=Cc(parseInt(NEON[R()*8|0].slice(1),16),1.1); for (const e of [-1,1]) L.box(C.glow,e*w/2,G0+h/2,q-.1,.16,h,.16,col,'FLR'); }
  }
  function O2(L,up,out){ return L.O.clone().multiplyScalar(out).add(V(0,up,0)); }

  // ---- lamps, signals, crossings, parked cars ----
  const metal=Cc(0x24272b), lampC=new THREE.Color(1,.74,.48); let k=0;
  for (let s=14;s<trackLen-10;s+=mobile?38:32,k++){ const side=k%2?1:-1,i=fi(s); if (blocked(i,0)) continue; const L=local(i,side),X=CH[Math.min(NC-1,Math.floor(i/DIV*NC))],q=edge+1.4; { const b=L.at(0,0,q); if (!clear(b.x,b.z,edge+.7)) continue; }
    L.box(X.trim,0,5.2,q,.22,10.4,.22,metal,'FBLR'); L.box(X.trim,0,.6,q,.5,1.2,.5,metal); L.box(X.trim,0,10.3,q-2,.14,.14,4.2,metal); L.box(X.trim,0,10.25,q-4,.55,.26,1.7,metal); L.box(X.glow,0,10.08,q-4,.42,.1,1.4,Cc(0xffb968,night?3.4:.5),'FDLR');
    lamps.push({pos:L.at(0,9.9,q-4),color:lampC,power:1.15,street:true}); }
  const paint=new Geo(), stripe=Cc(0xe6e6e2);
  for (let s=trackLen*.09;s<trackLen*.95;s+=trackLen/(mobile?8:11)){ const i=fi(s); if (blocked(i,0)||Math.abs(frames[i].bank)>.06) continue; const L=local(i,1),X=CH[Math.min(NC-1,Math.floor(i/DIV*NC))]; if ([-1,1].some(e=>{ const b=L.at(0,0,e*(edge+1)); return !clear(b.x,b.z,edge+.4); })) continue;
    for (const e of [-1,1]){ L.box(X.trim,0,5.2,e*(edge+1),.32,10.4,.32,metal,'FBLR'); } L.box(X.trim,0,10.2,0,.26,.26,edge*2+2,metal,'FBUDLR');
    for (const q of [-7.5,0,7.5]) for (const e of [-1,1]){ L.box(X.trim,e*.25,9.1,q,.5,2,.85,Cc(0x16181a),'FBUDLR'); L.box(X.glow,e*.52,8.5,q,.06,.42,.42,Cc(0x2cffa0,night?3.2:1.6),'LR'); L.box(X.trim,e*.52,9.1,q,.05,.4,.4,Cc(0x3a1a10),'LR'); L.box(X.trim,e*.52,9.7,q,.05,.4,.4,Cc(0x3a0c0c),'LR'); }
    const f=frames[i]; for (let q=-edge+2.4;q<edge-2;q+=1.7) paint.quad(V(f.pos.x,f.pos.y+.05,f.pos.z).addScaledVector(f.tan,5).addScaledVector(f.right,q),f.tan.clone().multiplyScalar(2),f.right.clone().multiplyScalar(.45),UPV,[0,0,1,1],stripe); }
  const cars=[]; for (const side of [-1,1]) for (let s=20;s<trackLen-20;s+=8.2+R()*(mobile?26:15)){ const i=fi(s); if (blocked(i,0)||blockedStand(i,side)) continue; const L=local(i,side),p=L.at(0,0,edge+4.3); if (!clear(p.x,p.z,edge+3)) continue; cars.push({p,a:Math.atan2(L.T.x,L.T.z)+(side<0?Math.PI:0),y:L.y0+.3,c:[0xd8a21a,0xd8a21a,0x9aa0a6,0x1c1f24,0x7a1f1c,0x22405e,0xd6d6d2,0x2f4a38][R()*8|0]}); }

  // ---- materials ----
  const em=night?1.7:sunset?.7:.10, wash={value:night?1:0};
  for (const st of new Set(CH.flatMap(c=>Object.keys(c.wall)))){ const gl=st==='glass', m=new THREE.MeshStandardMaterial(Object.assign({vertexColors:true,emissive:0xffffff,emissiveIntensity:em*(gl?.8:1),metalness:gl?.35:0,roughness:1,envMap:envTex,envMapIntensity:gl?1.5:.7},facade(st,an))); m.normalScale.set(gl?.5:1.1,gl?.5:1.1);
    // coloured light spilling up the walls from the neon and shopfronts
    m.onBeforeCompile=sh=>{ sh.uniforms.wash=wash; sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vWw;').replace('#include <project_vertex>','#include <project_vertex>\nvWw=(modelMatrix*vec4(transformed,1.)).xyz;');
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vWw; uniform float wash;').replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
        { float p=floor(dot(vWw.xz,vec2(.041,.037))*1.7); vec3 hue=.5+.5*cos(6.283*(fract(p*.381)+vec3(0.,.33,.67))); totalEmissiveRadiance+=wash*diffuseColor.rgb*(hue*.55*exp(-max(vWw.y-4.,0.)*.11)+vec3(1.,.62,.32)*.30*exp(-max(vWw.y-3.,0.)*.22)); }`); }; m.customProgramCacheKey=()=>'facade';
    for (const c of CH) if (c.wall[st]) group.add(c.wall[st].mesh(m,{shadow:true})); }
  const trimM=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.62,metalness:.15,envMap:envTex,envMapIntensity:.6});
  const shopM=new THREE.MeshBasicMaterial({map:shopTex(an),vertexColors:true}); shopM.color.setScalar(night?1.35:.62);
  const signM=new THREE.MeshBasicMaterial({map:signTex(district,D,an),vertexColors:true}); signM.color.setScalar(night?3.0:sunset?1.4:.85);
  const glowM=new THREE.MeshBasicMaterial({vertexColors:true});
  for (const c of CH) for (const [G,m] of [[c.trim,trimM],[c.shop,shopM],[c.sign,signM],[c.glow,glowM]]) if (G.size) group.add(G.mesh(m));
  if (paint.size) group.add(paint.mesh(new THREE.MeshStandardMaterial({vertexColors:true,roughness:.5,polygonOffset:true,polygonOffsetFactor:-2,transparent:true,opacity:.8}),{reflect:false}));

  // parked traffic
  if (cars.length){ const G=new Geo(), L={T:V(0,0,1),O:V(1,0,0)}, bx=(x,y,z,w,h,d,c,sl=0)=>{ const col=Cc(c),H=[w/2,h/2,d/2]; // sl narrows the top (raked glass)
        const P=(a,b,e)=>V(x+a*H[0]*(b>0?1-sl*.35:1),y+b*H[1],z+e*H[2]*(b>0?1-sl:1)), F=(p,n)=>{ for (const t of [[0,1,2],[0,2,3]]){ let [a,b,e]=t.map(j=>p[j]); if (new THREE.Vector3().crossVectors(b.clone().sub(a),e.clone().sub(a)).dot(n)<0) [b,e]=[e,b]; for (const v of [a,b,e]){ G.p.push(v.x,v.y,v.z); G.n.push(n.x,n.y,n.z); G.u.push(0,0); G.c.push(col.r,col.g,col.b); } } };
        F([P(-1,-1,1),P(1,-1,1),P(1,1,1),P(-1,1,1)],V(0,sl*.6,1).normalize()); F([P(-1,-1,-1),P(1,-1,-1),P(1,1,-1),P(-1,1,-1)],V(0,sl*.6,-1).normalize()); F([P(1,-1,-1),P(1,-1,1),P(1,1,1),P(1,1,-1)],V(1,sl*.3,0).normalize()); F([P(-1,-1,-1),P(-1,-1,1),P(-1,1,1),P(-1,1,-1)],V(-1,sl*.3,0).normalize()); F([P(-1,1,-1),P(1,1,-1),P(1,1,1),P(-1,1,1)],V(0,1,0)); };
    bx(0,.78,0,2.5,.72,6.1,0xffffff); bx(0,1.28,.05,2.4,.3,5.9,0xffffff,.05); bx(0,1.72,-.35,2.2,.72,3.5,0x0b0f15,.26); bx(0,2.1,-.35,1.72,.08,2.5,0xffffff); bx(0,.45,0,2.44,.3,6.2,0x101113);
    for (const a of [-1,1]) for (const z of [-1,1]) bx(a*1.12,.45,z*1.9,.4,.9,.95,0x0a0a0b); bx(0,.95,-3.07,2.1,.22,.06,0x3a0606); bx(0,.95,3.07,2.1,.2,.06,0xcfd4d8);
    const base=G.mesh(new THREE.MeshStandardMaterial({vertexColors:true,roughness:.28,metalness:.35,envMap:envTex,envMapIntensity:1.3}));
    const im=new THREE.InstancedMesh(base.geometry,base.material,cars.length), M=new THREE.Matrix4(), Q=new THREE.Quaternion(); cars.forEach((c,j)=>{ Q.setFromAxisAngle(UPV,c.a); M.compose(V(c.p.x,c.y,c.p.z),Q,V(1,1,1)); im.setMatrixAt(j,M); im.setColorAt(j,Cc(c.c)); });
    im.frustumCulled=false; im.castShadow=!mobile; im.userData.noShadow=mobile; im.layers.enable(REFLECT_LAYER); group.add(im);
    if (night){ const T=new Geo(), n=V(0,0,-1); for (const a of [-1,1]) T.quad(V(a*.85,.97,-3.12),V(.22,0,0),V(0,.09,0),n,[0,0,1,1],Cc(0xff1a10,1.5)); const g=T.mesh(glowM), tm=new THREE.InstancedMesh(g.geometry,glowM,cars.length); for (let j=0;j<cars.length;j++){ im.getMatrixAt(j,M); tm.setMatrixAt(j,M); } tm.frustumCulled=false; tm.userData.noShadow=true; tm.layers.enable(REFLECT_LAYER); group.add(tm); } }

  // ---- pavements ----
  { const pv=paving(an), p=[],n=[],u=[],seg=trackLen/DIV, out=FRONT+1.5; const pt=(f,l)=>[f.pos.x+f.right.x*l,f.pos.y+f.right.y*Math.sign(l)*edge+.02,f.pos.z+f.right.z*l];
    for (const sd of [-1,1]) for (let i=0;i<DIV;i++){ const a=frames[i],b=frames[(i+1)%DIV],far=pt(a,sd*out); if (!clear(far[0],far[2],edge+3)) continue; const A=pt(a,sd*edge),B=pt(b,sd*edge),C=pt(b,sd*out),E=pt(a,sd*out),v0=i*seg/6,v1=(i+1)*seg/6,ue=(out-edge)/6; const tri=sd>0?[[A,0,v0],[C,ue,v1],[B,0,v1],[A,0,v0],[E,ue,v0],[C,ue,v1]]:[[A,0,v0],[B,0,v1],[C,ue,v1],[A,0,v0],[C,ue,v1],[E,ue,v0]];
      for (const [q,x,y] of tri){ p.push(...q); n.push(0,1,0); u.push(x,y); } }
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.Float32BufferAttribute(p,3)); g.setAttribute('normal',new THREE.Float32BufferAttribute(n,3)); g.setAttribute('uv',new THREE.Float32BufferAttribute(u,2));
    const m=new THREE.MeshStandardMaterial({color:0x8b8d92,roughness:.82,side:THREE.DoubleSide,...pv}); if (fx) fx.wetSurface(m,.7); const me=new THREE.Mesh(g,m); me.receiveShadow=true; me.userData.noShadow=true; group.add(me); }
  return {group,lamps,buildings:nB,cars:cars.length};
}

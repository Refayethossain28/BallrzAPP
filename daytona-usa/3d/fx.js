// ----------------------------------------------------------------------------
//  APEX GP cinematic pipeline (WebGL2)
//    scene -> HDR target -> bloom pyramid + lamp light-scatter -> composite
//  plus a planar reflection pass for wet roads and world-space rain.
//
//  Everything here is optional: createFX() returns null when the device can't
//  do it, and the game then renders the scene straight to the canvas.
// ----------------------------------------------------------------------------
import * as THREE from 'three';

export const REFLECT_LAYER = 1;
export const MAX_LAMPS = 8;

const VS = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }`;
const NOISE = `
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x), mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x), f.y); }`;

class Quad {
  constructor(){
    this.cam=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0, 3,-1,0, -1,3,0],3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute([0,0, 2,0, 0,2],2));
    this.mesh=new THREE.Mesh(g); this.mesh.frustumCulled=false;
    this.scene=new THREE.Scene(); this.scene.add(this.mesh);
  }
  draw(r,mat,target){ this.mesh.material=mat; r.setRenderTarget(target); r.render(this.scene,this.cam); }
}
const pass=(fs,uniforms,extra)=>new THREE.ShaderMaterial(Object.assign({vertexShader:VS, fragmentShader:fs, uniforms, depthTest:false, depthWrite:false, toneMapped:false}, extra));

export function createFX(renderer, {mobile, auto=true}){
  const gl=renderer.getContext();
  if (typeof WebGL2RenderingContext==='undefined' || !(gl instanceof WebGL2RenderingContext)) return null;
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) return null;

  const HDR={type:THREE.HalfFloatType, format:THREE.RGBAFormat, minFilter:THREE.LinearFilter, magFilter:THREE.LinearFilter, depthBuffer:false, stencilBuffer:false};
  const LEVELS=5;
  // Resolution / reflection cadence, best first; stepped down when frames run long.
  const STEPS=[{s:1,refl:1},{s:0.85,refl:1},{s:0.72,refl:2},{s:0.6,refl:2},{s:0.5,refl:3}];
  let step=0, W=0, H=0, sceneRT=null, scatRT=null, reflRT=null, down=[], up=[];
  let frameNo=0, tAvg=0, tN=0, settle=0;
  const quad=new Quad();

  // ---- materials ----------------------------------------------------------
  const mBright=pass(`varying vec2 vUv; uniform sampler2D t; uniform vec2 px; uniform float th;
    vec3 s(vec2 o){ vec3 c=min(texture2D(t,vUv+o*px).rgb,vec3(14.)); return c; }
    void main(){ vec3 c=(s(vec2(-1,-1))+s(vec2(1,-1))+s(vec2(-1,1))+s(vec2(1,1)))*.25;
      float l=max(c.r,max(c.g,c.b)); float k=max(l-th,0.); k=k*k/(k+.35); gl_FragColor=vec4(c*k/max(l,1e-3),1.); }`,
    {t:{value:null},px:{value:new THREE.Vector2()},th:{value:0.9}});
  const mDown=pass(`varying vec2 vUv; uniform sampler2D t; uniform vec2 px;
    void main(){ vec3 c=texture2D(t,vUv).rgb*4.;
      c+=texture2D(t,vUv+px).rgb+texture2D(t,vUv-px).rgb+texture2D(t,vUv+vec2(px.x,-px.y)).rgb+texture2D(t,vUv+vec2(-px.x,px.y)).rgb;
      gl_FragColor=vec4(c/8.,1.); }`,{t:{value:null},px:{value:new THREE.Vector2()}});
  const mUp=pass(`varying vec2 vUv; uniform sampler2D t,b; uniform vec2 px; uniform float mixv;
    void main(){ vec3 c=texture2D(t,vUv+vec2(px.x*2.,0.)).rgb+texture2D(t,vUv-vec2(px.x*2.,0.)).rgb+texture2D(t,vUv+vec2(0.,px.y*2.)).rgb+texture2D(t,vUv-vec2(0.,px.y*2.)).rgb;
      c+=2.*(texture2D(t,vUv+px).rgb+texture2D(t,vUv-px).rgb+texture2D(t,vUv+vec2(px.x,-px.y)).rgb+texture2D(t,vUv+vec2(-px.x,px.y)).rgb);
      gl_FragColor=vec4(c/12.*mixv+texture2D(b,vUv).rgb,1.); }`,{t:{value:null},b:{value:null},px:{value:new THREE.Vector2()},mixv:{value:0.85}});

  const RAY=`uniform mat4 iProj, camW; uniform vec3 camP; uniform sampler2D tDepth;
    float rayTo(vec2 uv, out vec3 dir){ float z=texture2D(tDepth,uv).r; vec4 v=iProj*vec4(uv*2.-1.,z*2.-1.,1.); v.xyz/=v.w;
      dir=normalize(mat3(camW)*v.xyz); return z>.99999?1400.:length(v.xyz); }`;
  const cam={iProj:{value:new THREE.Matrix4()},camW:{value:new THREE.Matrix4()},camP:{value:new THREE.Vector3()},tDepth:{value:null}};
  const lampP=Array.from({length:MAX_LAMPS},()=>new THREE.Vector3(0,-999,0)), lampC=Array.from({length:MAX_LAMPS},()=>new THREE.Vector3());

  // Light scattered toward the eye by fog around each lamp: the closed-form
  // integral of 1/d^2 along the view ray, stopped at the scene depth.
  const mScat=pass(`varying vec2 vUv; ${RAY} uniform vec3 lp[${MAX_LAMPS}], lc[${MAX_LAMPS}]; uniform float amt;
    void main(){ vec3 d; float T=min(rayTo(vUv,d),320.); vec3 s=vec3(0.);
      for(int i=0;i<${MAX_LAMPS};i++){ vec3 q=lp[i]-camP; float b=dot(q,d); float h=sqrt(max(dot(q,q)-b*b,.6));
        s+=lc[i]*(atan((T-b)/h)-atan(-b/h))/h; }
      gl_FragColor=vec4(s*amt,1.); }`,
    Object.assign({lp:{value:lampP},lc:{value:lampC},amt:{value:0}},cam));

  const mComp=new THREE.ShaderMaterial({vertexShader:VS, depthTest:false, depthWrite:false, toneMapped:true,
    defines:{FXAA:mobile?1:0},
    uniforms:Object.assign({t:{value:null},tBloom:{value:null},tScat:{value:null},px:{value:new THREE.Vector2()},time:{value:0},
      bloom:{value:0.6},fogC:{value:new THREE.Color()},fogD:{value:0.002},fogK:{value:0.03},blur:{value:0},
      shadow:{value:new THREE.Vector3()},high:{value:new THREE.Vector3(1,1,1)},sat:{value:1},con:{value:1},vig:{value:0.35},grain:{value:0.03}},cam),
    fragmentShader:`varying vec2 vUv; ${RAY} ${NOISE}
    uniform sampler2D t,tBloom,tScat; uniform vec2 px; uniform float time,bloom,fogD,fogK,blur,sat,con,vig,grain; uniform vec3 fogC,shadow,high;
    float lum(vec3 c){ return dot(c/(1.+c),vec3(.3,.59,.11)); }
    vec3 aa(vec2 uv){ vec3 m=texture2D(t,uv).rgb;
      #if FXAA
      vec3 a=texture2D(t,uv+vec2(-1,-1)*px).rgb,b=texture2D(t,uv+vec2(1,-1)*px).rgb,c=texture2D(t,uv+vec2(-1,1)*px).rgb,d=texture2D(t,uv+px).rgb;
      float la=lum(a),lb=lum(b),lc=lum(c),ld=lum(d),lm=lum(m);
      float lo=min(lm,min(min(la,lb),min(lc,ld))),hi=max(lm,max(max(la,lb),max(lc,ld)));
      if(hi-lo>max(.03,hi*.1)){ vec2 dir=vec2(-((la+lb)-(lc+ld)),(la+lc)-(lb+ld)); dir*=1./(min(abs(dir.x),abs(dir.y))+.02); dir=clamp(dir,-6.,6.)*px;
        vec3 r=.5*(texture2D(t,uv-dir*.17).rgb+texture2D(t,uv+dir*.17).rgb); vec3 r2=r*.5+.25*(texture2D(t,uv-dir*.5).rgb+texture2D(t,uv+dir*.5).rgb);
        float l2=lum(r2); m=(l2<lo||l2>hi)?r:r2; }
      #endif
      return m; }
    void main(){
      vec3 c=aa(vUv);
      vec2 q=vUv-vec2(.5,.52); float rr=dot(q,q);
      float bl=blur*smoothstep(.06,.36,rr);
      if(bl>.002){ for(int i=1;i<5;i++) c+=texture2D(t,vUv-q*bl*float(i)*.25).rgb; c*=.2; }
      vec3 d; float T=rayTo(vUv,d);
      float dy=d.y*fogK; dy=abs(dy)<1e-4?1e-4:dy;
      float od=fogD*exp(-fogK*max(camP.y,0.))*(1.-exp(-dy*T))/dy;
      vec3 hit=camP+d*min(T,140.); od*=.65+.7*vn(hit.xz*.035+vec2(time*.35,time*.12));
      float tr=exp(-max(od,0.));
      vec3 B=texture2D(tBloom,vUv).rgb;
      c=c*tr+fogC*(1.-tr)+texture2D(tScat,vUv).rgb*(.35+.65*(1.-tr))+B*bloom;
      gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      c=gl_FragColor.rgb;
      float l=dot(c,vec3(.2126,.7152,.0722));
      c=mix(vec3(l),c,sat);
      c=mix(c+shadow*(1.-l)*(1.-l), c*high, smoothstep(0.,.75,l));
      c=max(mix(vec3(.18),c,con),0.);
      c*=1.-vig*smoothstep(.08,.62,rr);
      gl_FragColor=vec4(c,1.);
      #include <colorspace_fragment>
      gl_FragColor.rgb+=(h21(gl_FragCoord.xy+fract(time)*91.)-.5)*grain;
    }`});

  // ---- targets -------------------------------------------------------------
  function free(){ for (const r of [sceneRT,scatRT,reflRT,...down,...up]) if (r){ if (r.depthTexture) r.depthTexture.dispose(); r.dispose(); } down=[]; up=[]; }
  function alloc(){
    free();
    const s=STEPS[step].s, w=Math.max(2,Math.round(W*s)), h=Math.max(2,Math.round(H*s));
    sceneRT=new THREE.WebGLRenderTarget(w,h,Object.assign({},HDR,{depthBuffer:true, samples:mobile?0:4}));
    sceneRT.depthTexture=new THREE.DepthTexture(w,h,THREE.UnsignedIntType);
    scatRT=new THREE.WebGLRenderTarget(Math.max(2,w>>2),Math.max(2,h>>2),HDR);
    const rs=mobile?0.4:0.6;
    reflRT=new THREE.WebGLRenderTarget(Math.max(2,Math.round(w*rs)),Math.max(2,Math.round(h*rs)),Object.assign({},HDR,{depthBuffer:true}));
    let bw=w>>1, bh=h>>1;
    for (let i=0;i<LEVELS && bw>3 && bh>3;i++,bw>>=1,bh>>=1){
      down.push(new THREE.WebGLRenderTarget(bw,bh,HDR)); if (i) up.unshift(new THREE.WebGLRenderTarget(down[i-1].width,down[i-1].height,HDR)); }
    U.tRefl.value=reflRT.texture; U.reflPx.value.set(1/reflRT.width,1/reflRT.height);
  }

  // ---- planar reflection -----------------------------------------------------
  const U={ tRefl:{value:null}, reflM:{value:new THREE.Matrix4()}, reflPx:{value:new THREE.Vector2()}, wet:{value:0}, reflOn:{value:0}, uTime:{value:0}, drops:{value:0} };
  const vCam=new THREE.PerspectiveCamera(); vCam.layers.set(REFLECT_LAYER);
  const P=new THREE.Plane(), clip=new THREE.Vector4(), q4=new THREE.Vector4(), v1=new THREE.Vector3(), v2=new THREE.Vector3(), rot=new THREE.Matrix4();
  function reflect(scene,camera,point,n){
    camera.updateMatrixWorld();
    const cp=v1.setFromMatrixPosition(camera.matrixWorld);
    const view=v2.subVectors(point,cp); if (view.dot(n)>-0.05) return false;
    view.reflect(n).negate().add(point);
    vCam.position.copy(view);
    rot.extractRotation(camera.matrixWorld);
    const look=new THREE.Vector3(0,0,-1).applyMatrix4(rot).add(cp);
    const tgt=new THREE.Vector3().subVectors(point,look).reflect(n).negate().add(point);
    vCam.up.set(0,1,0).applyMatrix4(rot).reflect(n); vCam.lookAt(tgt);
    vCam.far=camera.far; vCam.updateMatrixWorld(); vCam.projectionMatrix.copy(camera.projectionMatrix);
    U.reflM.value.set(.5,0,0,.5, 0,.5,0,.5, 0,0,.5,.5, 0,0,0,1).multiply(vCam.projectionMatrix).multiply(vCam.matrixWorldInverse);
    // oblique near plane: nothing beneath the road leaks into the mirror
    P.setFromNormalAndCoplanarPoint(n,point).applyMatrix4(vCam.matrixWorldInverse);
    clip.set(P.normal.x,P.normal.y,P.normal.z,P.constant);
    const e=vCam.projectionMatrix.elements;
    q4.set((Math.sign(clip.x)+e[8])/e[0],(Math.sign(clip.y)+e[9])/e[5],-1,(1+e[10])/e[14]);
    clip.multiplyScalar(2/clip.dot(q4));
    e[2]=clip.x; e[6]=clip.y; e[10]=clip.z+1-0.003; e[14]=clip.w;
    const au=renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate=false;
    renderer.setRenderTarget(reflRT); renderer.clear(); renderer.render(scene,vCam);
    renderer.shadowMap.autoUpdate=au;
    return true;
  }

  // ---- wet-surface shader patch (road + pavement) ------------------------------
  function wetSurface(mat, strength){
    const S={value:strength};
    mat.onBeforeCompile=sh=>{
      Object.assign(sh.uniforms,U,{wetS:S});
      sh.vertexShader=sh.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vWP; varying vec4 vRP; uniform mat4 reflM;')
        .replace('#include <project_vertex>','#include <project_vertex>\nvWP=(modelMatrix*vec4(transformed,1.)).xyz; vRP=reflM*vec4(vWP,1.);');
      sh.fragmentShader=sh.fragmentShader.replace('#include <common>',`#include <common>
        varying vec3 vWP; varying vec4 vRP; uniform sampler2D tRefl; uniform vec2 reflPx; uniform float wet,reflOn,uTime,wetS,drops; ${NOISE}
        float gPud;
        vec2 ring(vec2 p){ vec2 c=floor(p), f=fract(p)-.5; float h=h21(c), a=fract(uTime*.9+h); f-=(vec2(h21(c+7.),h21(c+13.))-.5)*.5; float r=length(f);
          return f/max(r,.02)*sin((r-a*.45)*42.)*smoothstep(.07,0.,abs(r-a*.45))*(1.-a); }`)
        .replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
        gPud=smoothstep(.44,.66,vn(vWP.xz*.11)*.65+vn(vWP.xz*.43)*.35)*wet;
        roughnessFactor=mix(roughnessFactor,mix(.5,.2,gPud),wet);
        diffuseColor.rgb*=1.-wet*mix(.38,.62,gPud);`)
        .replace('#include <normal_fragment_maps>','#include <normal_fragment_maps>\nnormal=normalize(mix(normal,nonPerturbedNormal,wet*mix(.72,.97,gPud)));')
        .replace('#include <opaque_fragment>',`
        if(reflOn>.5){
          vec3 V=normalize(cameraPosition-vWP); float fr=.05+.95*pow(1.-clamp(abs(V.y),0.,1.),4.);
          vec2 uv=vRP.xy/vRP.w; float nearK=clamp(26./max(vRP.w,1.),.12,1.4);
          vec2 wob=(vec2(vn(vWP.xz*1.7),vn(vWP.zx*1.9+9.))-.5)*mix(.030,.006,gPud)*nearK;
          if(drops>.5) wob+=(ring(vWP.xz*.8)+ring(vWP.zx*1.3+4.))*.0035*nearK*gPud;
          uv+=wob; float st=mix(.045,.007,gPud)*nearK; vec3 R=vec3(0.); float ws=0.;
          float j=h21(gl_FragCoord.xy)-.5;
          for(int i=-3;i<4;i++){ float k=(float(i)+j)/3.; float w=1.-abs(k)*.6; R+=min(texture2D(tRefl,clamp(uv+vec2(k*st*.16,k*st),.002,.998)).rgb,vec3(9.))*w; ws+=w; }
          R/=ws; float k=wetS*wet*mix(.42,.95,gPud)*mix(.3,1.,fr);
          outgoingLight=outgoingLight*(1.-k*.55)+R*k;
        }
        #include <opaque_fragment>`);
    };
    mat.customProgramCacheKey=()=>'wet';
    return mat;
  }

  // ---- world-space rain ----------------------------------------------------------
  let rain=null;
  function makeRain(){
    const N=mobile?700:1800, p=new Float32Array(N*12), c=new Float32Array(N*8), ix=[];
    for (let i=0;i<N;i++){ const a=Math.random(),b=Math.random(),d=Math.random();
      for (let k=0;k<4;k++){ p.set([a,b,d],(i*4+k)*3); c.set([k&1?1:-1,k>>1],(i*4+k)*2); } ix.push(i*4,i*4+1,i*4+2,i*4+1,i*4+3,i*4+2); }
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(p,3)); g.setAttribute('cn',new THREE.BufferAttribute(c,2)); g.setIndex(ix);
    const m=new THREE.ShaderMaterial({transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide,
      uniforms:{cp:{value:new THREE.Vector3()},vel:{value:new THREE.Vector3()},time:U.uTime,col:{value:new THREE.Color(0.5,0.6,0.8)}},
      vertexShader:`attribute vec2 cn; uniform vec3 cp,vel; uniform float time; varying float a;
        void main(){ vec3 B=vec3(46.,26.,46.); vec3 w=mod(position*B+vec3(0.,-time*(34.+position.x*9.),0.)-cp,B)-B*.5; w.y+=4.;
          vec3 dir=normalize(vec3(0.,-36.,0.)-vel*.55); float L=.55+position.z*.5; vec3 side=normalize(cross(dir,normalize(w)+1e-4));
          float dist=length(w); a=smoothstep(1.2,4.,dist)*(1.-smoothstep(16.,23.,dist))*(1.-cn.y*.75);
          gl_Position=projectionMatrix*viewMatrix*vec4(cp+w+dir*-cn.y*L*(1.+length(vel)*.012)+side*cn.x*(.008+dist*.0011),1.); }`,
      fragmentShader:`uniform vec3 col; varying float a; void main(){ gl_FragColor=vec4(col*a*.42,1.); }`});
    const mesh=new THREE.Mesh(g,m); mesh.frustumCulled=false; mesh.renderOrder=20; mesh.userData.noShadow=true; return mesh;
  }

  // ---- looks: grade + fog + bloom per time of day --------------------------------
  const LOOK={
    night:{th:0.9,bloom:0.75,fogC:[0.024,0.030,0.068],fogD:0.0075,fogK:0.035,scat:1,shadow:[0.000,0.012,0.030],high:[1.06,0.99,0.96],sat:1.18,con:1.08,vig:0.5,grain:0.035},
    sunset:{th:1.5,bloom:0.45,fogC:[0.62,0.30,0.17],fogD:0.0028,fogK:0.02,scat:0,shadow:[0.010,0.004,0.012],high:[1.08,1.0,0.90],sat:1.12,con:1.05,vig:0.36,grain:0.025},
    day:{th:2.2,bloom:0.28,fogC:[0.52,0.60,0.70],fogD:0.0014,fogK:0.014,scat:0,shadow:[0.0,0.004,0.014],high:[1.03,1.0,0.965],sat:1.08,con:1.05,vig:0.28,grain:0.02},
  };
  let look=LOOK.day, lamps=[];
  function setLook({night,sunset,rain:wet,city,scene}){
    look=Object.assign({},LOOK[night?'night':sunset?'sunset':'day']);
    if (wet && !night){ look.fogD*=2.6; look.fogC=sunset?[0.42,0.24,0.18]:[0.36,0.41,0.47]; look.sat*=0.92; look.bloom+=0.12; look.vig+=0.08; }
    if (night && !city){ look.fogD*=0.6; }
    const u=mComp.uniforms; u.fogC.value.setRGB(...look.fogC); u.fogD.value=look.fogD; u.fogK.value=look.fogK; u.bloom.value=look.bloom;
    u.shadow.value.set(...look.shadow); u.high.value.set(...look.high); u.sat.value=look.sat; u.con.value=look.con; u.vig.value=look.vig; u.grain.value=look.grain;
    mBright.uniforms.th.value=look.th;
    U.wet.value=wet?1:(night&&city?0.55:0); U.drops.value=wet?1:0;
    if (rain) scene.remove(rain);
    if (wet){ if (!rain) rain=makeRain(); rain.material.uniforms.col.value.setRGB(...(night?[0.42,0.48,0.66]:[0.5,0.55,0.62])); scene.add(rain); }
    settle=0; tAvg=0; tN=0;
  }

  const vel=new THREE.Vector3(), lastP=new THREE.Vector3();
  const fx={
    U, wetSurface, setLook, dead:false,
    setLamps(l){ lamps=l||[]; },
    get mirrors(){ return U.wet.value>0; },
    setSize(w,h){ if (w===W&&h===H) return; W=w; H=h; alloc(); },
    state(){ return {step, w:sceneRT&&sceneRT.width, h:sceneRT&&sceneRT.height, wet:U.wet.value, lamps:lamps.length}; },
    render(scene,camera,o){
      const dt=o.dt||0.016, u=mComp.uniforms;
      U.uTime.value=(U.uTime.value+dt)%1000; u.time.value=U.uTime.value; frameNo++;
      camera.updateMatrixWorld();
      if (rain && rain.parent){ vel.subVectors(camera.position,lastP).divideScalar(Math.max(dt,0.004)); if (vel.length()>140) vel.setLength(140);
        rain.material.uniforms.cp.value.copy(camera.position); rain.material.uniforms.vel.value.copy(vel); }
      lastP.copy(camera.position);
      // reflection (cadence drops on slower devices; the matrix goes stale with it, so it stays aligned)
      if (fx.mirrors && o.plane){ if (frameNo%STEPS[step].refl===0 || !U.reflOn.value) U.reflOn.value=reflect(scene,camera,o.plane.point,o.plane.normal)?1:0; }
      else U.reflOn.value=0;
      renderer.setRenderTarget(sceneRT); renderer.clear(); renderer.render(scene,camera);
      renderer.info.autoReset=false;
      // bloom pyramid
      mBright.uniforms.t.value=sceneRT.texture; mBright.uniforms.px.value.set(.5/sceneRT.width,.5/sceneRT.height).multiplyScalar(2); quad.draw(renderer,mBright,down[0]);
      for (let i=1;i<down.length;i++){ mDown.uniforms.t.value=down[i-1].texture; mDown.uniforms.px.value.set(1/down[i-1].width,1/down[i-1].height); quad.draw(renderer,mDown,down[i]); }
      let src=down[down.length-1];
      for (let i=0;i<up.length;i++){ const base=down[down.length-2-i]; mUp.uniforms.t.value=src.texture; mUp.uniforms.b.value=base.texture; mUp.uniforms.px.value.set(.5/src.width,.5/src.height); quad.draw(renderer,mUp,up[i]); src=up[i]; }
      // lamp scatter
      cam.iProj.value.copy(camera.projectionMatrixInverse); cam.camW.value.copy(camera.matrixWorld); cam.camP.value.copy(camera.position); cam.tDepth.value=sceneRT.depthTexture;
      const scat=look.scat && lamps.length;
      if (scat){
        const f=v1.set(0,0,-1).transformDirection(camera.matrixWorld);
        const near=lamps.map(l=>{ v2.subVectors(l.pos,camera.position); const a=v2.dot(f); return {l,d:v2.length()*(a<-6?9:1)}; }).sort((a,b)=>a.d-b.d);
        const edge=near.length>MAX_LAMPS?near[MAX_LAMPS].d:1e9;       // fade the furthest so none pops
        for (let i=0;i<MAX_LAMPS;i++){ const n=near[i]; if (!n){ lampC[i].set(0,0,0); continue; }
          const k=Math.min(1,Math.max(0,(edge-n.d)/(edge*0.25)))*n.l.power; lampP[i].copy(n.l.pos); lampC[i].set(n.l.color.r*k,n.l.color.g*k,n.l.color.b*k); }
      }
      mScat.uniforms.amt.value=scat?0.17*(U.drops.value?1.15:0.8):0; quad.draw(renderer,mScat,scatRT);
      u.t.value=sceneRT.texture; u.tBloom.value=src.texture; u.tScat.value=scatRT.texture; u.px.value.set(1/sceneRT.width,1/sceneRT.height); u.blur.value=o.blur||0;
      quad.draw(renderer,mComp,null);
      renderer.info.autoReset=true;
      // step resolution down if the device can't hold ~50fps once the scene has settled
      settle+=dt; if (auto && settle>2.5 && dt<0.09){ tAvg+=dt; if (++tN>=75){ if (tAvg/tN>0.0205 && step<STEPS.length-1){ step++; alloc(); settle=1; } tAvg=0; tN=0; } }
    },
    dispose(){ free(); if (rain&&rain.parent) rain.parent.remove(rain); },
  };
  return fx;
}

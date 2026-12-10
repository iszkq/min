/* Independently implemented from the wxocr GetMergeOffsetInner observations.
 * No Tencent executable code is loaded. UMD permits testing the actual worker core. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;else root.captureMotionCore=api;
})(typeof self==='object'?self:globalThis,function(){
  'use strict';
  function borders(a,b,w,h){
    const same=y=>{for(let x=1;x<w-1;x++){const i=(y*w+x)*4;for(let c=0;c<3;c++)if(a[i+c]!==b[i+c])return false;}return true;};
    let top=0,bottom=0;
    while(top<h&&same(top))top++;
    if(top===h)return {unchanged:true,top:0,bottom:0};
    while(bottom<h-top&&same(h-bottom-1))bottom++;
    return {top,bottom};
  }
  // Compatibility fallback for very low-feature pages (e.g. colored bands).
  // Deliberately separate from the recovered ORB path; rejects blank/ambiguous data.
  function pixelFallback(a,b,w,h,edge){
    const W=Math.min(96,w-4),H=h-edge.top-edge.bottom;
    if(W<2||H<8)return {reason:'low-texture'};
    const gray=(p,y,x)=>{const i=(y*w+Math.round(2+x*(w-5)/(W-1)))*4;return (p[i]+p[i+1]+p[i+2])/3;};
    const A=new Float32Array(W*H),B=new Float32Array(W*H);
    let texture=0;
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){
      const i=y*W+x;A[i]=gray(a,y+edge.top,x);B[i]=gray(b,y+edge.top,x);
      if(y)texture+=Math.abs(A[i]-A[i-W]);
    }
    if(texture/(W*H)<.8)return {reason:'low-texture'};
    const candidates=[];
    for(let d=-Math.min(Math.floor(h*.6),H-8);d<=Math.min(Math.floor(h*.6),H-8);d++){
      if(!d)continue;
      let error=0,n=0;const step=Math.max(1,Math.floor((H-Math.abs(d))/150));
      for(let y=Math.max(0,-d)+1;y<Math.min(H,H-d)-1;y+=step)for(let x=1;x<W-1;x+=2){
        error+=Math.abs(A[(y+d)*W+x]-B[y*W+x]);n++;
      }
      if(n)candidates.push({offset:d,error:error/n});
    }
    candidates.sort((x,y)=>x.error-y.error);
    const best=candidates[0],other=candidates.find(c=>Math.abs(c.offset-best.offset)>3);
    if(!best||best.error>5||other&&other.error-best.error<.6)return {reason:'ambiguous'};
    const offset=refineOffset(a,b,w,h,edge,best.offset);
    return confirmsOverlap(a,b,w,h,edge,offset)?{...best,offset,method:'pixels',votes:0}:{reason:'unverified'};
  }
  function refineOffset(a,b,w,h,edge,offset){
    let refined=offset,error=Infinity;
    for(let d=offset-2;d<=offset+2;d++){
      if(!d||Math.abs(d)>h*.6)continue;
      let sum=0,count=0;const start=Math.max(edge.top,edge.top-d)+2,end=Math.min(h-edge.bottom,h-edge.bottom-d)-2;
      // Every native row matters: skipping rows aliases separators and banded pages.
      for(let y=start;y<end;y++)for(let x=3;x<w-3;x+=Math.max(1,Math.floor(w/32))){
        const ai=((y+d)*w+x)*4,bi=(y*w+x)*4;
        for(let c=0;c<3;c++){sum+=Math.min(60,Math.abs(a[ai+c]-b[bi+c]));count++;}
      }
      if(count&&sum/count<error){error=sum/count;refined=d;}
    }
    return refined;
  }
  // A single highly textured widget can win the descriptor vote even when
  // the rest of the screen did not move with it. Verify the proposed shift
  // over the shared viewport, allowing a few changing tiles (cursor, ads).
  function confirmsOverlap(a,b,w,h,edge,offset){
    const start=Math.max(edge.top,edge.top-offset),end=Math.min(h-edge.bottom,h-edge.bottom-offset);
    if(end-start<12||w<12)return false;
    let agrees=0,supports=0;
    const difference=(i,j)=>Math.min(60,(Math.abs(a[i]-b[j])+Math.abs(a[i+1]-b[j+1])+Math.abs(a[i+2]-b[j+2]))/3);
    for(let row=0;row<3;row++)for(let col=0;col<3;col++){
      const y0=start+Math.floor(row*(end-start)/3),y1=start+Math.floor((row+1)*(end-start)/3);
      const x0=1+Math.floor(col*(w-2)/3),x1=1+Math.floor((col+1)*(w-2)/3);
      let shifted=0,stationary=0,count=0;
      const yStep=Math.max(1,Math.floor((y1-y0)/40)),xStep=Math.max(1,Math.floor((x1-x0)/24));
      for(let y=y0;y<y1;y+=yStep)for(let x=x0;x<x1;x+=xStep){
        const index=(y*w+x)*4;
        shifted+=difference(index+offset*w*4,index);
        stationary+=difference(index,index);
        count++;
      }
      if(shifted<=count*10){
        agrees++;
        if(stationary-shifted>=count*1.5)supports++;
      }
    }
    return agrees>=6&&supports>=2;
  }
  function estimate(cv,a,b,w,h,cache){
    if(!Number.isInteger(w)||!Number.isInteger(h)||w<4||h<4||a.length!==w*h*4||b.length!==a.length)return {reason:'dimensions'};
    const edge=borders(a,b,w,h);
    if(edge.unchanged)return {unchanged:true,offset:0,method:'equal'};
    const allocated=[],own=o=>(allocated.push(o),o);
    try{
      const ma=own(cv.matFromArray(h,w,cv.CV_8UC4,a)),mb=own(cv.matFromArray(h,w,cv.CV_8UC4,b));
      // Keep 31px around identical chrome so ORB's edge exclusion falls on its boundary.
      const top=Math.max(1,edge.top-31),bottom=Math.max(1,edge.bottom-31);
      const ra=own(ma.roi(new cv.Rect(1,top,w-2,h-top-bottom))),rb=own(mb.roi(new cv.Rect(1,top,w-2,h-top-bottom)));
      const ga=own(new cv.Mat()),gb=own(new cv.Mat());cv.cvtColor(ra,ga,cv.COLOR_RGBA2GRAY);cv.cvtColor(rb,gb,cv.COLOR_RGBA2GRAY);
      const orb=cache?cache.orb:own(new cv.ORB(2000,1.2,8,31,0,2,0,31,20)),mask=own(new cv.Mat());
      function features(data,gray){
        if(cache){
          const hit=cache.entries.find(entry=>entry.w===w&&entry.h===h&&entry.top===top&&entry.bottom===bottom&&equalBytes(entry.data,data));
          if(hit){cache.hits++;cache.entries.splice(cache.entries.indexOf(hit),1);cache.entries.push(hit);return hit;}
        }
        const keypoints=new cv.KeyPointVector(),descriptors=new cv.Mat();
        try{orb.detectAndCompute(gray,mask,keypoints,descriptors);}catch(error){keypoints.delete();descriptors.delete();throw error;}
        const entry={keypoints,descriptors,data,w,h,top,bottom};
        if(cache){cache.entries.push(entry);if(cache.entries.length>2){const old=cache.entries.shift();old.keypoints.delete();old.descriptors.delete();}}
        else{own(keypoints);own(descriptors);}
        return entry;
      }
      const fa=features(a,ga),fb=features(b,gb),ka=fa.keypoints,kb=fb.keypoints,da=fa.descriptors,db=fb.descriptors;
      if(da.rows<5||db.rows<5)return {...pixelFallback(a,b,w,h,edge),...edge};
      const matcher=own(new cv.BFMatcher(cv.NORM_HAMMING,false)),knn=own(new cv.DMatchVectorVector());matcher.knnMatch(da,db,knn,5);
      const groups=[],hist=new Map();let initial=0;
      const delta=m=>{
        const p=ka.get(m.queryIdx).pt,q=kb.get(m.trainIdx).pt;
        if(Math.abs(Math.round(p.x)-Math.round(q.x))>=5)return null;
        const dy=Math.round(p.y)-Math.round(q.y);return Math.abs(dy)<2?0:dy;
      };
      for(let i=0;i<knn.size();i++){
        const row=knn.get(i);try{
          const g=[];for(let j=0;j<row.size();j++){const m=row.get(j);g.push({queryIdx:m.queryIdx,trainIdx:m.trainIdx,distance:m.distance});}
          groups.push(g);
          if(g.length>=2&&g[0].distance<g[1].distance*.75)for(const m of g.slice(0,2)){
            if(m.distance>20)continue;const d=delta(m);if(d===null)continue;hist.set(d,(hist.get(d)||0)+1);initial++;
          }
        }finally{row.delete();}
      }
      const zero=hist.get(0)||0,candidates=[...hist].filter(([,n])=>initial<=zero+n*20).map(([d])=>d);
      const votes=candidates.map(offset=>({offset,votes:groups.reduce((n,g)=>n+g.filter(m=>m.distance<=20&&delta(m)!==null&&Math.abs(delta(m)-offset)<2).length,0)})).sort((x,y)=>y.votes-x.votes);
      const best=votes[0],competitor=best&&votes.find(v=>Math.abs(v.offset-best.offset)>3);
      // Conservative product guard beyond the recovered histogram: do not splice uncertain matches.
      if(!best||best.votes<4||competitor&&competitor.votes>best.votes*.8)return {reason:'ambiguous',...edge,method:'orb'};
      if(Math.abs(best.offset)>h*.6)return {reason:'fast-scroll',...edge,method:'orb'};
      if(!best.offset)return {reason:'no-motion',...edge,method:'orb'};
      // ORB pyramid coordinates can be a pixel out. Refine only near its voted
      // displacement using original RGB pixels (never resize the vertical axis).
      const refined=refineOffset(a,b,w,h,edge,best.offset);
      if(!confirmsOverlap(a,b,w,h,edge,refined))return {reason:'unverified',...edge,method:'orb'};
      return {...best,offset:refined,...edge,method:'orb',features:ka.size(),confidence:best.votes/Math.max(1,initial)};
    }finally{for(let i=allocated.length-1;i>=0;i--)allocated[i].delete();}
  }
  class Coverage{
    constructor(height){this.height=height;this.position=0;this.min=0;this.max=height;}
    plan(offset){const position=this.position+offset,min=Math.min(this.min,position),max=Math.max(this.max,position+this.height);return {position,min,max,prepend:this.min-min,append:max-this.max,height:max-min};}
    commit(plan){this.position=plan.position;this.min=plan.min;this.max=plan.max;}
  }
  function equalBytes(a,b){
    if(a.length!==b.length)return false;
    const x=new Uint32Array(a.buffer,a.byteOffset,a.length/4),y=new Uint32Array(b.buffer,b.byteOffset,b.length/4);
    for(let i=0;i<x.length;i++)if(x[i]!==y[i])return false;return true;
  }
  function createEstimator(cv){
    const cache={orb:new cv.ORB(2000,1.2,8,31,0,2,0,31,20),entries:[],hits:0};
    return {estimate:(a,b,w,h)=>estimate(cv,a,b,w,h,cache),get cacheHits(){return cache.hits;},close(){for(const entry of cache.entries){entry.keypoints.delete();entry.descriptors.delete();}cache.entries=[];cache.orb.delete();}};
  }
  return {estimate,borders,pixelFallback,confirmsOverlap,Coverage,createEstimator};
});

// Match the actual overlapping pixels, rather than guessing the scroll distance.
window.captureStitch = {
  overlap(previous,next) {
    // Keep native vertical pixels. Resizing both axes changed the phase of text
    // and separators at fractional DPI and could select a false overlap.
    const width=96,height=previous.height,ratio=1;
    // Exclude the selection outline and native edge antialiasing from matching.
    function pixels(source){const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(source,4,0,source.width-8,source.height,0,0,width,height);return ctx.getImageData(0,0,width,height).data;}
    const a=pixels(previous),b=pixels(next);
    let same=0;for(let i=0;i<a.length;i+=4)same+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
    if(same/(a.length/4*3)<.6)return {unchanged:true};
    let best={score:Infinity,shift:0,texture:0};
    for(let shift=1;shift<height*.94;shift++){
      const overlap=height-shift;let error=0,samples=0,texture=0;
      const step=Math.max(1,Math.floor(overlap/160));
      for(let y=2;y<overlap-2;y+=step)for(let x=2;x<width-2;x+=2){
        const ai=((y+shift)*width+x)*4,bi=(y*width+x)*4;
        const edge=Math.abs(a[ai]-a[ai-4])+Math.abs(a[ai]-a[ai-width*4])+Math.abs(b[bi]-b[bi-4])+Math.abs(b[bi]-b[bi-width*4]);
        const weight=1+Math.min(8,edge/20);texture+=edge;samples+=weight*3;
        for(let c=0;c<3;c++)error+=Math.abs(a[ai+c]-b[bi+c])*weight;
      }
      if(samples<60)continue;
      const score=error/samples + shift/height*.25;
      if(score<best.score)best={score,shift,texture};
    }
    if(best.score>9||!best.shift||best.texture<100)return null;
    return {overlap:Math.round((height-best.shift)/ratio),score:best.score};
  }
};

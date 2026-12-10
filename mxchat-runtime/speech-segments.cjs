const RATE=16000,PAD=Math.round(RATE*.2),OVERLAP=RATE;
const clean=text=>String(text||'').replace(/<\|[^>]*\|>/g,'').trim();

function speechSegments(samples){
  const segments=[];
  for(let start=0;start<samples.length;){
    let end=Math.min(samples.length,start+30*RATE);
    if(end<samples.length){
      // Prefer a genuine pause, not merely the quietest syllable in a word.
      let quietStart=null,best=null;
      for(let p=end-5*RATE;p<end;p+=320){
        let energy=0;for(let i=p;i<p+320;i++)energy+=samples[i]*samples[i];
        if(energy/320<.000025){quietStart??=p;if(p+320-quietStart>=.3*RATE)best=Math.floor((quietStart+p+320)/2);}
        else quietStart=null;
      }
      if(best!==null)end=best;
    }
    segments.push({start,end});
    if(end===samples.length)break;
    start=end-OVERLAP;
  }
  return segments.map((segment,i)=>({...segment,
    keepFrom:i?(segments[i-1].end+segment.start)/2/RATE:-Infinity,
    keepUntil:i+1<segments.length?(segment.end+segments[i+1].start)/2/RATE:Infinity,
  }));
}

function paddedSegment(samples,{start,end}){
  const result=new Float32Array(end-start+2*PAD);result.set(samples.subarray(start,end),PAD);return result;
}

function segmentResult(result,segment){
  const text=clean(result.text),tokens=result.tokens,timestamps=result.timestamps;
  const join=values=>clean(values.join('').replace(/▁/g,' '));
  // SenseVoice supplies token timestamps. Use overlap as acoustic context and
  // keep each token on one side of the shared midpoint, preserving repetitions.
  if(Array.isArray(tokens)&&tokens.length&&Array.isArray(timestamps)&&timestamps.length===tokens.length&&
    timestamps.every(Number.isFinite)&&join(tokens)===text){
    const kept=tokens.filter((_,i)=>{
      const time=segment.start/RATE+timestamps[i]-PAD/RATE;
      return time>=segment.keepFrom&&time<segment.keepUntil;
    });
    const rawText=kept.join('').replace(/▁/g,' ').replace(/<\|[^>]*\|>/g,'');
    return {text:clean(rawText),rawText,timed:true};
  }
  return {text,timed:false};
}

function appendSegment(previous,current){
  // Preserve token whitespace across seams: a boundary may split an English
  // word into subword tokens, which must not acquire an extra space.
  if(current.timed&&typeof current.rawText==='string')return previous+current.rawText;
  let next=current.text;
  // Compatibility fallback for runtimes without token timing. Remove only an
  // exact overlap, never fuzzy-match similar words into missing content.
  if(!current.timed)for(let n=Math.min(80,previous.length,next.length);n>=2;n--){if(previous.endsWith(next.slice(0,n))){next=next.slice(n);break;}}
  return previous+(previous&&next&&/[a-z0-9]$/i.test(previous)&&/^[a-z0-9]/i.test(next)?' ':'')+next;
}

module.exports={speechSegments,paddedSegment,segmentResult,appendSegment};

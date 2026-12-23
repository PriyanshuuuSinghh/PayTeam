export function hourlyRows(buckets,key) {
  return Array.from({length:24},(_,i)=>({
    label:String(i).padStart(2,"0")+":00",
    current:buckets[i]?.current[key]??null,
    previous:buckets[i]?.previous[key]??null,
  }));
}

// Integer units throughout (paise, counts or millionths of a coin).
// Aim for five intervals, rounding to a conventional 1/2/2.5/5/10 step.
export function chartScale(rows,previous) {
  const max=rows.reduce((m,r)=>[r.current,previous?r.previous:null].reduce((a,v)=>v!=null&&BigInt(v)>a?BigInt(v):a,m),0n);
  if(max===0n)return {maximum:0n,step:0n};
  const raw=(max+4n)/5n;
  const base=10n**BigInt(raw.toString().length-1);
  const step=[base,2n*base,(5n*base+1n)/2n,5n*base,10n*base].find(n=>n>=raw);
  return {maximum:((max+step-1n)/step)*step,step};
}

export function chartMode(rows, bars=false) {
  if(rows.length===0 || rows.every(r=>r.current==null&&r.previous==null)) return "empty";
  if(rows.length===1) return "comparison";
  return bars || rows.filter(r=>r.current!=null).length<=1 ? "bars" : "trend";
}

// Break paths at missing observations; never draw an area across a gap.
export function seriesSegments(rows,key) {
  const segments=[];
  let segment=[];
  rows.forEach((row,index)=>{
    if(row[key]==null) {
      if(segment.length) segments.push(segment);
      segment=[];
    } else segment.push({index,value:row[key]});
  });
  if(segment.length) segments.push(segment);
  return segments;
}

export function chartFraction(value,maximum) {
  return maximum>0n ? Number(BigInt(value)*1000000n/maximum)/1000000 : 0;
}

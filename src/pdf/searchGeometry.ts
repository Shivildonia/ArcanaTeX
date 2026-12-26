export type TextRun={str?:string;transform?:number[];width?:number;height?:number;dir?:string};
export type MatchRun={run:TextRun;from:number;to:number};
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase();
// Normalized query can span several PDF text runs. Keep run offsets rather
// than putting the document text in the UI or retaining every page's text.
export function matchOccurrences(items:TextRun[],query:string,limit=500):{hit:boolean;matches:MatchRun[][];truncated:boolean}{
  const q=normalize(query);if(!q)return {hit:false,matches:[],truncated:false};
  const runs=items.flatMap(run=>{const text=normalize(run.str??'');return text?[{run,text}]:[];});
  const content=runs.map(r=>r.text).join('');let match=content.indexOf(q),hit=match>=0;
  const matches:MatchRun[][]=[];let idx=0,offset=0;
  while(match>=0&&matches.length<limit){const end=match+q.length;const ranges:MatchRun[]=[];
    while(idx<runs.length&&offset+runs[idx].text.length<=match){offset+=runs[idx++].text.length;}
    let i=idx,start=offset;
    while(i<runs.length&&start<end&&ranges.length<Math.max(1,q.length)){const r=runs[i],len=r.text.length;let from=Math.max(0,match-start)/len,to=Math.min(len,end-start)/len;if(r.run.dir==='rtl')[from,to]=[1-to,1-from];ranges.push({run:r.run,from,to});start+=len;i++;}
    matches.push(ranges);match=content.indexOf(q,end);
  }
  return {hit,matches,truncated:match>=0};
}
export function matchRuns(items:TextRun[],query:string,limit=500){const result=matchOccurrences(items,query,limit);return {hit:result.hit,ranges:result.matches.flat().slice(0,limit)};}
export function highlightGeometry(match:MatchRun,viewport:number[]){
  const t=match.run.transform,w=match.run.width,h=match.run.height;
  if(!t||t.length!==6||viewport.length!==6||!t.every(Number.isFinite)||!viewport.every(Number.isFinite)||typeof w!=='number'||!Number.isFinite(w)||w<=0||typeof h!=='number'||!Number.isFinite(h)||h<=0)return null;
  const [a,b,c,d,e,f]=viewport, [x,y,,,tx,ty]=t;
  const bx=a*x+c*y,by=b*x+d*y,length=Math.hypot(bx,by),scale=Math.hypot(a,b);if(!length||!scale)return null;
  const ux=bx/length,uy=by/length,height=h*scale,width=w*scale*(match.to-match.from),start=w*scale*match.from;
  const left=a*tx+c*ty+e+ux*start+uy*height,top=b*tx+d*ty+f+uy*start-ux*height;
  if(![left,top,width,height].every(Number.isFinite)||width<=0||height<=0)return null;
  return {left,top,width,height,angle:Math.atan2(uy,ux)};
}
